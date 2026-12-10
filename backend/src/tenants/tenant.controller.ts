import { Controller, Get, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { ZodBody, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { TenantService } from './tenant.service';
import { TenantExportService } from './export/tenant-export.service';
import { AuditLogService } from '../common/audit/audit-log.service';

const updateSchema = z.object({ name: z.string().trim().min(2).max(100) });
const auditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.date().optional(),
});

@Controller('tenant')
export class TenantController {
  constructor(
    private readonly tenants: TenantService,
    private readonly exporter: TenantExportService,
    private readonly audit: AuditLogService,
  ) {}

  @Get()
  get(@CurrentUser() ctx: AuthContext) {
    return this.tenants.get(ctx);
  }

  @Roles('admin')
  @Patch()
  async update(@CurrentUser() ctx: AuthContext, @ZodBody(updateSchema) body: z.infer<typeof updateSchema>) {
    const t = await this.tenants.update(ctx, body);
    await this.audit.record(ctx.tenantId, ctx, 'settings.updated', { type: 'tenant', id: ctx.tenantId }, body);
    return t;
  }

  @Roles('admin')
  @Post('export')
  export(@CurrentUser() ctx: AuthContext) {
    return this.exporter.request(ctx);
  }

  @Roles('admin')
  @Get('audit-log')
  auditLog(@CurrentUser() ctx: AuthContext, @ZodQuery(auditQuery) q: z.infer<typeof auditQuery>) {
    return this.audit.list(ctx, q);
  }
}
