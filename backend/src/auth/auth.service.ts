import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Membership, Tenant, User } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuditLogService } from '../common/audit/audit-log.service';
import { UserService } from '../users/user.service';
import { TenantService } from '../tenants/tenant.service';
import { AccessTokenPayload } from './jwt.module';
import { AuthContext } from '../common/auth-context';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface TenantSummary {
  id: string;
  name: string;
  slug: string;
  role: string;
  membershipId: string;
}

export type LoginResult =
  | { status: 'authenticated'; tokens: TokenPair; tenant: TenantSummary; user: PublicUser }
  | { status: 'select_tenant'; tenants: TenantSummary[] };

export interface PublicUser {
  id: string;
  email: string;
  name: string;
}

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantAwarePrismaService,
    private readonly jwt: JwtService,
    private readonly users: UserService,
    private readonly tenants: TenantService,
    private readonly audit: AuditLogService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async signup(input: { organizationName: string; name: string; email: string; password: string }) {
    const email = input.email.toLowerCase().trim();
    const { tenant, user, membership } = await this.db.bypassRls('auth.signup', async (tx) => {
      let user = await tx.user.findUnique({ where: { email } });
      if (user) {
        // Existing identity creating another workspace: must prove ownership of the account.
        const ok = user.hashedPassword && (await this.users.verifyPassword(input.password, user.hashedPassword));
        if (!ok) throw new ConflictException('An account with this email already exists. Sign in to create another workspace.');
      } else {
        user = await tx.user.create({
          data: { email, name: input.name.trim(), hashedPassword: await this.users.hashPassword(input.password) },
        });
      }
      const { tenant, membership } = await this.tenants.provision(tx, input.organizationName, user.id);
      return { tenant, user, membership };
    });

    const tokens = await this.issueTokens(user, membership);
    await this.audit.record(tenant.id, { userId: user.id, membershipId: membership.id }, 'auth.signup', {
      type: 'tenant',
      id: tenant.id,
    });
    return { tokens, tenant: this.tenantSummary(tenant, membership), user: this.publicUser(user) };
  }

  async login(input: { email: string; password: string; tenantId?: string }): Promise<LoginResult> {
    const email = input.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = user?.hashedPassword && (await this.users.verifyPassword(input.password, user.hashedPassword));
    if (!user || !ok || user.erasedAt) throw new UnauthorizedException('Invalid email or password');
    return this.loginForUser(user, input.tenantId);
  }

  /** Shared by password and OAuth logins: resolves the tenant context (explicit tenant required when ambiguous). */
  async loginForUser(user: User, tenantId?: string): Promise<LoginResult> {
    const memberships = await this.db.bypassRls('auth.login.list_memberships', (tx) =>
      tx.membership.findMany({ where: { userId: user.id, status: 'active' }, include: { tenant: true } }),
    );
    if (memberships.length === 0) throw new UnauthorizedException('No active workspace for this account');

    let chosen = memberships[0];
    if (tenantId) {
      const match = memberships.find((m) => m.tenantId === tenantId);
      if (!match) throw new UnauthorizedException('You are not a member of that workspace');
      chosen = match;
    } else if (memberships.length > 1) {
      return { status: 'select_tenant', tenants: memberships.map((m) => this.tenantSummary(m.tenant, m)) };
    }

    const tokens = await this.issueTokens(user, chosen);
    await this.audit.record(chosen.tenantId, { userId: user.id, membershipId: chosen.id }, 'auth.login', {
      type: 'user',
      id: user.id,
    });
    return { status: 'authenticated', tokens, tenant: this.tenantSummary(chosen.tenant, chosen), user: this.publicUser(user) };
  }

  async refresh(refreshToken: string): Promise<{ tokens: TokenPair; tenant: TenantSummary; user: PublicUser }> {
    const tokenHash = sha256(refreshToken);
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!row || row.revokedAt || row.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh token is invalid or expired');
    }
    const membership = await this.db.forTenant(row.tenantId).membership.findFirst({
      where: { id: row.membershipId, status: 'active' },
      include: { tenant: true, user: true },
    });
    if (!membership) throw new UnauthorizedException('Membership is no longer active');

    // Rotate: revoke the presented token and issue a new pair.
    await this.prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    const tokens = await this.issueTokens(membership.user, membership);
    return { tokens, tenant: this.tenantSummary(membership.tenant, membership), user: this.publicUser(membership.user) };
  }

  async logout(refreshToken: string | undefined, ctx?: AuthContext): Promise<void> {
    if (refreshToken) {
      await this.prisma.refreshToken.updateMany({ where: { tokenHash: sha256(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
    }
    if (ctx) await this.audit.record(ctx.tenantId, ctx, 'auth.logout', { type: 'user', id: ctx.userId });
  }

  async me(ctx: AuthContext) {
    const membership = await this.db.forTenant(ctx.tenantId).membership.findUniqueOrThrow({
      where: { id: ctx.membershipId },
      include: { tenant: true, user: true },
    });
    const tenants = await this.db.bypassRls('auth.me.list_tenants', (tx) =>
      tx.membership.findMany({ where: { userId: ctx.userId, status: 'active' }, include: { tenant: true } }),
    );
    return {
      user: { ...this.publicUser(membership.user), notificationPreferences: membership.user.notificationPreferences },
      tenant: this.tenantSummary(membership.tenant, membership),
      membership: { id: membership.id, role: membership.role },
      tenants: tenants.map((m) => this.tenantSummary(m.tenant, m)),
    };
  }

  async issueTokens(user: User, membership: Membership): Promise<TokenPair> {
    const payload: AccessTokenPayload = {
      sub: user.id,
      tid: membership.tenantId,
      mid: membership.id,
      role: membership.role,
      type: 'access',
    };
    const accessToken = await this.jwt.signAsync(payload);
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: membership.tenantId,
        membershipId: membership.id,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.env.JWT_REFRESH_TTL_SECONDS * 1000),
      },
    });
    return { accessToken, refreshToken, expiresIn: this.env.JWT_ACCESS_TTL_SECONDS };
  }

  tenantSummary(tenant: Tenant, membership: Membership): TenantSummary {
    return { id: tenant.id, name: tenant.name, slug: tenant.slug, role: membership.role, membershipId: membership.id };
  }

  publicUser(user: User): PublicUser {
    return { id: user.id, email: user.email, name: user.name };
  }

  assertPasswordStrength(password: string): void {
    if (password.length < 10) throw new BadRequestException('Password must be at least 10 characters');
  }
}
