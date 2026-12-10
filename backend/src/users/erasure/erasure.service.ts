import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { TenantAwarePrismaService } from '../../common/prisma/tenant-aware-prisma.service';
import { AuditLogService } from '../../common/audit/audit-log.service';
import { SessionRevocationService } from '../../auth/session-revocation.service';
import { AuthContext } from '../../common/auth-context';

/**
 * Right-to-erasure (FR-026): replaces personal identifiers with anonymised
 * placeholders while preserving foreign keys so historical metrics stay intact.
 */
@Injectable()
export class ErasureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
    private readonly sessions: SessionRevocationService,
  ) {}

  async eraseSelf(ctx: AuthContext): Promise<{ erased: true }> {
    const memberships = await this.db.bypassRls('erasure.list_memberships', (tx) =>
      tx.membership.findMany({ where: { userId: ctx.userId } }),
    );
    for (const m of memberships) {
      await this.audit.record(m.tenantId, ctx, 'user.erasure_requested', { type: 'user', id: ctx.userId });
    }
    const placeholder = `erased-${ctx.userId.slice(0, 8)}`;
    await this.prisma.user.update({
      where: { id: ctx.userId },
      data: {
        name: 'Deleted user',
        email: `${placeholder}@erased.invalid`,
        hashedPassword: null,
        oauthProvider: null,
        oauthSubject: null,
        notificationPreferences: { email: false, inApp: false },
        erasedAt: new Date(),
      },
    });
    await this.db.bypassRls('erasure.deactivate_memberships', (tx) =>
      tx.membership.updateMany({ where: { userId: ctx.userId }, data: { status: 'removed' } }),
    );
    await this.sessions.revokeAllForUser(ctx.userId);
    return { erased: true };
  }
}
