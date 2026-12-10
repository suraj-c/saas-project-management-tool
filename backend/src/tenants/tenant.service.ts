import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'workspace';
}

@Injectable()
export class TenantService {
  constructor(private readonly db: TenantAwarePrismaService) {}

  /**
   * Atomically provisions a tenant and its founding admin membership.
   * Must run inside a bypass transaction because the tenant does not exist yet.
   */
  async provision(tx: Prisma.TransactionClient, name: string, founderUserId: string) {
    const slug = `${slugify(name)}-${randomBytes(3).toString('hex')}`;
    const tenant = await tx.tenant.create({ data: { name: name.trim(), slug } });
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, TRUE)`;
    const membership = await tx.membership.create({
      data: { tenantId: tenant.id, userId: founderUserId, role: 'admin', status: 'active', acceptedAt: new Date() },
    });
    return { tenant, membership };
  }

  get(ctx: AuthContext) {
    return this.db.forTenant(ctx.tenantId).tenant.findUniqueOrThrow({ where: { id: ctx.tenantId } });
  }

  update(ctx: AuthContext, data: { name?: string }) {
    return this.db.forTenant(ctx.tenantId).tenant.update({ where: { id: ctx.tenantId }, data });
  }
}
