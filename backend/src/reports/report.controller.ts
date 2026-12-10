import { Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators';
import { AuthContext } from '../common/auth-context';
import { Roles } from '../common/rbac/roles.guard';
import { UuidParam, ZodBody, ZodQuery } from '../common/pipes/zod-validation.pipe';
import { ReportService } from './report.service';
import { ExportService } from './export.service';
import { AuditLogService } from '../common/audit/audit-log.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dateish = z.string().datetime().or(isoDate);

export const reportFilterSchema = z.object({
  projectId: z.string().uuid().optional(),
  membershipId: z.string().uuid().optional(),
  from: dateish.optional(),
  to: dateish.optional(),
});
type Raw = z.infer<typeof reportFilterSchema>;

const toFilters = (q: Raw) => ({
  projectId: q.projectId,
  membershipId: q.membershipId,
  from: q.from ? new Date(q.from) : undefined,
  to: q.to ? new Date(q.to) : undefined,
});

const exportSchema = reportFilterSchema.extend({
  type: z.enum(['time-entries', 'tasks', 'tasks-completed', 'hours-logged', 'overdue-tasks']),
});

/** Reports: viewers are denied; members get personal scope; managers/admins get workspace scope. */
@Controller('reports')
export class ReportController {
  constructor(
    private readonly reports: ReportService,
    private readonly exports: ExportService,
    private readonly audit: AuditLogService,
  ) {}

  @Roles('member')
  @Get('summary')
  summary(@CurrentUser() ctx: AuthContext, @ZodQuery(reportFilterSchema) q: Raw) {
    return this.reports.summary(ctx, toFilters(q));
  }

  @Roles('member')
  @Get('tasks-completed')
  tasksCompleted(@CurrentUser() ctx: AuthContext, @ZodQuery(reportFilterSchema) q: Raw) {
    return this.reports.tasksCompleted(ctx, toFilters(q));
  }

  @Roles('member')
  @Get('hours-logged')
  hoursLogged(@CurrentUser() ctx: AuthContext, @ZodQuery(reportFilterSchema) q: Raw) {
    return this.reports.hoursLogged(ctx, toFilters(q));
  }

  @Roles('member')
  @Get('overdue-tasks')
  overdue(@CurrentUser() ctx: AuthContext, @ZodQuery(reportFilterSchema) q: Raw) {
    return this.reports.overdueTasks(ctx, toFilters(q));
  }

  @Roles('member')
  @Get('project-progress')
  progress(@CurrentUser() ctx: AuthContext, @ZodQuery(reportFilterSchema) q: Raw) {
    return this.reports.projectProgress(ctx, toFilters(q));
  }

  @Roles('member')
  @Post('exports')
  async requestExport(@CurrentUser() ctx: AuthContext, @ZodBody(exportSchema) body: z.infer<typeof exportSchema>) {
    const { type, ...rest } = body;
    return this.exports.request(ctx, type, toFilters(rest));
  }

  @Roles('member')
  @Get('exports')
  listExports(@CurrentUser() ctx: AuthContext) {
    return this.exports.list(ctx);
  }

  @Roles('member')
  @Get('exports/:id')
  exportStatus(@CurrentUser() ctx: AuthContext, @UuidParam() id: string) {
    return this.exports.status(ctx, id);
  }
}
