import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from './prisma.service';

/** A Prisma client bound to a transaction (interactive `$transaction` callback). */
export type Tx = Prisma.TransactionClient;

/**
 * Builds a Prisma client extension that wraps every model operation in a
 * transaction which first sets `app.tenant_id` so PostgreSQL Row-Level Security
 * policies filter rows to the given tenant. This is the documented Prisma
 * RLS pattern (prisma-client-extensions/row-level-security).
 */
export function createTenantClient(prisma: PrismaClient, tenantId: string) {
  return prisma.$extends({
    name: `tenant:${tenantId}`,
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await prisma.$transaction([
            prisma.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, TRUE)`,
            query(args),
          ]);
          return result;
        },
      },
    },
  });
}

export type TenantClient = ReturnType<typeof createTenantClient>;

@Injectable()
export class TenantAwarePrismaService {
  private readonly clients = new Map<string, TenantClient>();

  constructor(private readonly prisma: PrismaService) {}

  /** Model-level client for a tenant (every call runs with `app.tenant_id` set). */
  forTenant(tenantId: string): TenantClient {
    let client = this.clients.get(tenantId);
    if (!client) {
      client = createTenantClient(this.prisma, tenantId);
      this.clients.set(tenantId, client);
      // Prevent unbounded growth in long-lived processes serving many tenants.
      if (this.clients.size > 500) {
        const oldest = this.clients.keys().next().value;
        if (oldest) this.clients.delete(oldest);
      }
    }
    return client;
  }

  /**
   * Interactive transaction scoped to a tenant. Use for multi-statement units
   * of work and for raw SQL (`tx.$queryRaw`) which the model extension cannot wrap.
   */
  transaction<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, TRUE)`;
      return fn(tx);
    });
  }

  /**
   * Cross-tenant transaction. RLS policies honour `app.bypass_rls = 'on'`.
   *
   * RESTRICTED (Constitution Principle I): only authentication flows that must
   * look up a user's memberships across tenants (sign-up, login, invitation
   * acceptance) may call this. Every call site must be reviewed and audited.
   */
  bypassRls<T>(reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', TRUE)`;
      await tx.$executeRaw`SELECT set_config('app.bypass_reason', ${reason}, TRUE)`;
      return fn(tx);
    });
  }

  /** Raw client for global tables only (users, refresh_tokens). */
  get global(): PrismaService {
    return this.prisma;
  }
}
