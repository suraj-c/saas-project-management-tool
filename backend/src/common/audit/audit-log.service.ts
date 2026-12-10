import { Global, Injectable, Module, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../prisma/tenant-aware-prisma.service';
import { AuthContext } from '../auth-context';
import { auditEventsCounter } from '../metrics/metrics.module';

export type AuditAction =
  | 'auth.signup'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.refresh'
  | 'member.invited'
  | 'member.accepted'
  | 'member.role_changed'
  | 'member.removed'
  | 'project.created'
  | 'project.updated'
  | 'project.archived'
  | 'project.deleted'
  | 'time_entry.updated_by_manager'
  | 'time_entry.deleted_by_manager'
  | 'report.viewed'
  | 'export.requested'
  | 'export.downloaded'
  | 'tenant.export_requested'
  | 'user.erasure_requested'
  | 'settings.updated';

export interface AuditActor {
  userId?: string;
  membershipId?: string;
}

export interface AuditLogRow {
  id: string;
  tenant_id: string;
  actor_user_id: string | null;
  actor_membership_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: Prisma.JsonValue;
  prev_hash: string | null;
  hash: string;
  created_at: Date;
}

/**
 * Append-only audit log. Every write goes through the `audit_log_append`
 * stored procedure which maintains a per-tenant SHA-256 hash chain.
 */
@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(private readonly db: TenantAwarePrismaService) {}

  async record(
    tenantId: string,
    actor: AuditActor | AuthContext,
    action: AuditAction,
    resource: { type: string; id?: string | null },
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    const actorUserId = 'userId' in actor ? actor.userId ?? null : null;
    const actorMembershipId = 'membershipId' in actor ? actor.membershipId ?? null : null;
    try {
      await this.db.transaction(tenantId, async (tx) => {
        await tx.$executeRaw`
          SELECT audit_log_append(
            ${tenantId}::uuid,
            ${actorUserId}::uuid,
            ${actorMembershipId}::uuid,
            ${action},
            ${resource.type},
            ${resource.id ?? null},
            ${JSON.stringify(metadata)}::jsonb
          )`;
      });
      auditEventsCounter.inc({ action });
    } catch (err) {
      // Audit failures must never break the user action, but they are loud.
      this.logger.error({ msg: 'audit_log_write_failed', action, tenant_id: tenantId, err });
    }
  }

  async list(ctx: AuthContext, opts: { limit: number; before?: Date }): Promise<AuditLogRow[]> {
    return this.db.transaction(ctx.tenantId, (tx) =>
      tx.$queryRaw<AuditLogRow[]>`
        SELECT * FROM audit_log
        WHERE tenant_id = ${ctx.tenantId}::uuid
          ${opts.before ? Prisma.sql`AND created_at < ${opts.before}` : Prisma.empty}
        ORDER BY created_at DESC
        LIMIT ${opts.limit}`,
    );
  }

  /** Recomputes the hash chain for a tenant and reports the first broken link, if any. */
  async verifyChain(tenantId: string): Promise<{ ok: boolean; brokenAt?: string }> {
    const rows = await this.db.transaction(tenantId, (tx) =>
      tx.$queryRaw<{ id: string; ok: boolean }[]>`SELECT * FROM audit_log_verify_chain(${tenantId}::uuid)`,
    );
    const broken = rows.find((r) => !r.ok);
    return broken ? { ok: false, brokenAt: broken.id } : { ok: true };
  }
}

@Global()
@Module({ providers: [AuditLogService], exports: [AuditLogService] })
export class AuditModule {}
