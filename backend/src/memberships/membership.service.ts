import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Role, User } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuditLogService } from '../common/audit/audit-log.service';
import { AuthContext } from '../common/auth-context';
import { JOBS, QUEUES } from '../common/queue/queue.module';
import { UserService } from '../users/user.service';
import { AuthService, sha256 } from '../auth/auth.service';
import { SessionRevocationService } from '../auth/session-revocation.service';
import { ENV, Env } from '../config/env';
import { SendInvitationJob } from './jobs/send-invitation.job';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class MembershipService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
    private readonly users: UserService,
    private readonly auth: AuthService,
    private readonly sessions: SessionRevocationService,
    @InjectQueue(QUEUES.email) private readonly emailQueue: Queue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  list(ctx: AuthContext) {
    return this.db.forTenant(ctx.tenantId).membership.findMany({
      where: { status: { in: ['active', 'invited', 'suspended'] } },
      include: { user: { select: { id: true, email: true, name: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  async invite(ctx: AuthContext, input: { email: string; role: Role }) {
    const email = input.email.toLowerCase().trim();
    const token = randomBytes(32).toString('base64url');
    const tokenHash = sha256(token);

    const { membership, tenant } = await this.db.bypassRls('membership.invite.find_or_create_user', async (tx) => {
      const user = await this.users.findOrCreateByEmail(tx, email);
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId}, TRUE)`;
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId } });
      const existing = await tx.membership.findUnique({ where: { tenantId_userId: { tenantId: ctx.tenantId, userId: user.id } } });
      if (existing && existing.status === 'active') throw new ConflictException('This user is already a member of the workspace');
      const data = {
        role: input.role,
        status: 'invited' as const,
        invitedById: ctx.membershipId,
        invitedAt: new Date(),
        inviteTokenHash: tokenHash,
        inviteExpiresAt: new Date(Date.now() + INVITE_TTL_MS),
        acceptedAt: null,
      };
      const membership = existing
        ? await tx.membership.update({ where: { id: existing.id }, data, include: { user: true } })
        : await tx.membership.create({ data: { ...data, tenantId: ctx.tenantId, userId: user.id }, include: { user: true } });
      return { membership, tenant };
    });

    const acceptUrl = `${this.env.PUBLIC_WEB_URL.replace(/\/$/, '')}/accept-invitation?token=${token}`;
    await this.emailQueue.add(
      JOBS.sendInvitation,
      {
        invitationId: membership.id,
        to: email,
        tenantName: tenant.name,
        inviterName: ctx.name,
        role: input.role,
        acceptUrl,
      } satisfies SendInvitationJob,
      { jobId: `invite:${membership.id}:${tokenHash.slice(0, 12)}` },
    );
    await this.audit.record(ctx.tenantId, ctx, 'member.invited', { type: 'membership', id: membership.id }, { role: input.role });

    const { user, inviteTokenHash: _h, ...rest } = membership;
    return {
      ...rest,
      user: { id: user.id, email: user.email, name: user.name },
      // Returned once so admins can share the link manually when email is not configured.
      acceptUrl,
    };
  }

  /** Public: accept an invitation token. New users must supply name + password. */
  async accept(input: { token: string; name?: string; password?: string }) {
    const tokenHash = sha256(input.token);
    const result = await this.db.bypassRls('membership.accept', async (tx) => {
      const membership = await tx.membership.findUnique({ where: { inviteTokenHash: tokenHash }, include: { user: true, tenant: true } });
      if (!membership || membership.status !== 'invited') throw new NotFoundException('Invitation not found or already used');
      if (membership.inviteExpiresAt && membership.inviteExpiresAt < new Date()) throw new BadRequestException('Invitation has expired');

      let user = membership.user;
      const isNewUser = !user.hashedPassword && !user.oauthProvider;
      if (isNewUser) {
        if (!input.password) throw new BadRequestException('Password is required to create your account');
        this.auth.assertPasswordStrength(input.password);
        user = await tx.user.update({
          where: { id: user.id },
          data: { name: input.name?.trim() || user.name, hashedPassword: await this.users.hashPassword(input.password) },
        });
      }
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${membership.tenantId}, TRUE)`;
      const updated = await tx.membership.update({
        where: { id: membership.id },
        data: { status: 'active', acceptedAt: new Date(), inviteTokenHash: null, inviteExpiresAt: null },
      });
      return { membership: updated, user, tenant: membership.tenant };
    });

    const tokens = await this.auth.issueTokens(result.user, result.membership);
    await this.audit.record(result.tenant.id, { userId: result.user.id, membershipId: result.membership.id }, 'member.accepted', {
      type: 'membership',
      id: result.membership.id,
    });
    return {
      tokens,
      tenant: this.auth.tenantSummary(result.tenant, result.membership),
      user: this.auth.publicUser(result.user),
    };
  }

  /** Accept an invitation on behalf of an OAuth-authenticated user (email must match). */
  async acceptForUser(token: string, user: User): Promise<void> {
    const tokenHash = sha256(token);
    await this.db.bypassRls('membership.accept_oauth', async (tx) => {
      const membership = await tx.membership.findUnique({ where: { inviteTokenHash: tokenHash } });
      if (!membership || membership.status !== 'invited') throw new NotFoundException('Invitation not found or already used');
      if (membership.userId !== user.id) throw new UnauthorizedException('This invitation was issued to a different email address');
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${membership.tenantId}, TRUE)`;
      await tx.membership.update({
        where: { id: membership.id },
        data: { status: 'active', acceptedAt: new Date(), inviteTokenHash: null, inviteExpiresAt: null },
      });
    });
  }

  /** Public: preview of an invitation so the accept page can show workspace + whether a password is needed. */
  async preview(token: string) {
    const tokenHash = sha256(token);
    const m = await this.db.bypassRls('membership.preview', (tx) =>
      tx.membership.findUnique({ where: { inviteTokenHash: tokenHash }, include: { user: true, tenant: true } }),
    );
    if (!m || m.status !== 'invited') throw new NotFoundException('Invitation not found or already used');
    return {
      tenantName: m.tenant.name,
      email: m.user.email,
      role: m.role,
      requiresPassword: !m.user.hashedPassword && !m.user.oauthProvider,
      expiresAt: m.inviteExpiresAt,
    };
  }

  async updateRole(ctx: AuthContext, membershipId: string, role: Role) {
    const client = this.db.forTenant(ctx.tenantId);
    const target = await client.membership.findFirst({ where: { id: membershipId, status: { not: 'removed' } } });
    if (!target) throw new NotFoundException('Member not found');
    if (target.role === 'admin' && role !== 'admin') await this.assertNotLastAdmin(ctx.tenantId, target.id);
    const updated = await client.membership.update({
      where: { id: membershipId },
      data: { role },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    await this.audit.record(ctx.tenantId, ctx, 'member.role_changed', { type: 'membership', id: membershipId }, { from: target.role, to: role });
    return updated;
  }

  async remove(ctx: AuthContext, membershipId: string): Promise<void> {
    if (membershipId === ctx.membershipId) throw new ForbiddenException('You cannot remove yourself; transfer admin rights first');
    const client = this.db.forTenant(ctx.tenantId);
    const target = await client.membership.findFirst({ where: { id: membershipId, status: { not: 'removed' } } });
    if (!target) throw new NotFoundException('Member not found');
    if (target.role === 'admin') await this.assertNotLastAdmin(ctx.tenantId, target.id);
    await client.membership.update({ where: { id: membershipId }, data: { status: 'removed', inviteTokenHash: null } });
    await this.sessions.revokeForMembership(target.userId, ctx.tenantId, target.id);
    await this.audit.record(ctx.tenantId, ctx, 'member.removed', { type: 'membership', id: membershipId }, { role: target.role });
  }

  private async assertNotLastAdmin(tenantId: string, excludingId: string): Promise<void> {
    const admins = await this.db.forTenant(tenantId).membership.count({ where: { role: 'admin', status: 'active', id: { not: excludingId } } });
    if (admins === 0) throw new ForbiddenException('A workspace must keep at least one admin');
  }
}
