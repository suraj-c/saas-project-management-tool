import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Raw PrismaClient. Use ONLY for global (non tenant-scoped) tables such as
 * `users` and `refresh_tokens`. Tenant data must go through
 * {@link TenantAwarePrismaService} so that `app.tenant_id` is set for RLS.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({ log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'] });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.assertRlsEffective();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Constitution Principle I: PostgreSQL ignores RLS for superusers and roles
   * with BYPASSRLS, which would silently disable tenant isolation. Refuse to
   * start with such a connection (set ALLOW_INSECURE_DB_ROLE=true only for
   * throwaway local experiments).
   */
  private async assertRlsEffective(): Promise<void> {
    const [row] = await this.$queryRaw<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    if (row && (row.rolsuper || row.rolbypassrls)) {
      const msg = `Database role "${row.rolname}" is ${row.rolsuper ? 'a superuser' : 'BYPASSRLS'}; Row-Level Security would not be enforced. Connect as a non-privileged role (see infra/postgres/).`;
      if (process.env.ALLOW_INSECURE_DB_ROLE === 'true') {
        this.logger.error(`${msg} Continuing because ALLOW_INSECURE_DB_ROLE=true.`);
        return;
      }
      throw new Error(msg);
    }
  }
}
