import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { PassThrough } from 'node:stream';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { StorageService } from '../common/storage/storage.module';
import { AuditLogService } from '../common/audit/audit-log.service';
import { RealtimeService } from '../realtime/realtime.service';
import { JOBS, QUEUES } from '../common/queue/queue.module';
import { AuthContext, roleAtLeast } from '../common/auth-context';
import { csvRow } from './csv';
import { ReportFilters, ReportService } from './report.service';
import { TenantExportJob, TenantExportService } from '../tenants/export/tenant-export.service';

export type ExportType = 'time-entries' | 'tasks' | 'tasks-completed' | 'hours-logged' | 'overdue-tasks';

export interface ExportReportJob {
  exportId: string;
  tenantId: string;
  membershipId: string;
  type: ExportType;
  filters: { projectId?: string; membershipId?: string; from?: string; to?: string };
}

const PAGE = 2000;

@Injectable()
export class ExportService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
    private readonly storage: StorageService,
    private readonly reports: ReportService,
    @InjectQueue(QUEUES.exports) private readonly queue: Queue,
  ) {}

  async request(ctx: AuthContext, type: ExportType, raw: ReportFilters) {
    // Members may export only their personal scope; the report service enforces that.
    const f = this.reports.scope(ctx, raw);
    const filters = { projectId: f.projectId, membershipId: f.membershipId, from: f.from?.toISOString(), to: f.to?.toISOString() };
    const exp = await this.db.forTenant(ctx.tenantId).export.create({
      data: { tenantId: ctx.tenantId, requestedByMembershipId: ctx.membershipId, type, filters: filters as Prisma.InputJsonValue },
    });
    await this.queue.add(
      JOBS.exportReport,
      { exportId: exp.id, tenantId: ctx.tenantId, membershipId: ctx.membershipId, type, filters } satisfies ExportReportJob,
      { jobId: `export:${exp.id}` },
    );
    await this.audit.record(ctx.tenantId, ctx, 'export.requested', { type: 'export', id: exp.id }, { exportType: type, filters });
    return exp;
  }

  async status(ctx: AuthContext, id: string) {
    const exp = await this.db.forTenant(ctx.tenantId).export.findFirst({ where: { id } });
    if (!exp) throw new NotFoundException('Export not found');
    if (exp.requestedByMembershipId !== ctx.membershipId && !roleAtLeast(ctx.role, 'admin')) {
      throw new ForbiddenException('You can only access your own exports');
    }
    let downloadUrl: string | null = null;
    if (exp.status === 'completed' && exp.fileKey) {
      const ext = exp.type === 'tenant-dump' ? 'json' : 'csv';
      downloadUrl = await this.storage.signedDownloadUrl(exp.fileKey, `${exp.type}-${exp.id.slice(0, 8)}.${ext}`);
      await this.audit.record(ctx.tenantId, ctx, 'export.downloaded', { type: 'export', id });
    }
    return { ...exp, downloadUrl, downloadUrlExpiresInSeconds: downloadUrl ? 900 : null };
  }

  list(ctx: AuthContext) {
    return this.db.forTenant(ctx.tenantId).export.findMany({
      where: roleAtLeast(ctx.role, 'admin') ? {} : { requestedByMembershipId: ctx.membershipId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}

/** Single consumer for the `exports` queue (report CSVs and tenant dumps). */
@Processor(QUEUES.exports, { concurrency: 2 })
export class ExportProcessor extends WorkerHost {
  private readonly logger = new Logger(ExportProcessor.name);

  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly storage: StorageService,
    private readonly realtime: RealtimeService,
    private readonly tenantExports: TenantExportService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === JOBS.tenantExport) return this.tenantExports.run(job.data as TenantExportJob);
    if (job.name !== JOBS.exportReport) return;
    const data = job.data as ExportReportJob;
    const client = this.db.forTenant(data.tenantId);
    await client.export.update({ where: { id: data.exportId }, data: { status: 'running' } });
    try {
      const key = this.storage.tenantKey(data.tenantId, 'exports', `${data.exportId}-${data.type}.csv`);
      const stream = new PassThrough();
      const upload = this.storage.uploadStream(key, stream, 'text/csv; charset=utf-8');
      await this.writeCsv(data, stream);
      stream.end();
      await upload;
      await client.export.update({ where: { id: data.exportId }, data: { status: 'completed', fileKey: key, completedAt: new Date() } });
      await this.realtime.toMember(data.tenantId, data.membershipId, 'export.completed', { exportId: data.exportId, type: data.type });
    } catch (err) {
      this.logger.error(`export ${data.exportId} failed: ${(err as Error).message}`);
      await client.export.update({ where: { id: data.exportId }, data: { status: 'failed', error: (err as Error).message } });
      await this.realtime.toMember(data.tenantId, data.membershipId, 'export.failed', { exportId: data.exportId, type: data.type });
      throw err;
    }
  }

  /** Streams rows page by page with keyset pagination so 50k+ rows never sit in memory at once (SC-008). */
  private async writeCsv(data: ExportReportJob, out: PassThrough): Promise<void> {
    const f = data.filters;
    const from = f.from ? new Date(f.from) : undefined;
    const to = f.to ? new Date(f.to) : undefined;
    const client = this.db.forTenant(data.tenantId);
    const write = (line: string) => new Promise<void>((resolve) => (out.write(line) ? resolve() : out.once('drain', resolve)));

    if (data.type === 'time-entries' || data.type === 'hours-logged') {
      await write(csvRow(['id', 'date', 'started_at', 'stopped_at', 'duration_seconds', 'hours', 'source', 'member', 'member_email', 'project', 'task', 'task_deleted', 'notes']));
      let cursor: string | undefined;
      for (;;) {
        const rows = await client.timeEntry.findMany({
          where: {
            stoppedAt: { not: null },
            ...(from || to ? { startedAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
            ...(f.projectId ? { task: { projectId: f.projectId } } : {}),
            ...(f.membershipId ? { userMembershipId: f.membershipId } : {}),
          },
          include: { task: { select: { title: true, deletedAt: true, project: { select: { name: true } } } }, membership: { select: { user: { select: { name: true, email: true } } } } },
          orderBy: { id: 'asc' },
          take: PAGE,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        for (const r of rows) {
          await write(csvRow([r.id, r.startedAt.toISOString().slice(0, 10), r.startedAt, r.stoppedAt, r.durationSeconds, ((r.durationSeconds ?? 0) / 3600).toFixed(2), r.source, r.membership.user.name, r.membership.user.email, r.task.project.name, r.task.title, r.task.deletedAt ? 'yes' : 'no', r.notes]));
        }
        if (rows.length < PAGE) break;
        cursor = rows[rows.length - 1].id;
      }
      return;
    }

    await write(csvRow(['id', 'project', 'title', 'status', 'priority', 'assignee', 'reporter', 'due_date', 'completed_at', 'created_at', 'overdue']));
    let cursor: string | undefined;
    const now = new Date();
    for (;;) {
      const rows = await client.task.findMany({
        where: {
          deletedAt: null,
          ...(f.projectId ? { projectId: f.projectId } : {}),
          ...(f.membershipId ? { assigneeMembershipId: f.membershipId } : {}),
          ...(data.type === 'tasks-completed' ? { completedAt: { not: null, ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
          ...(data.type === 'overdue-tasks' ? { completedAt: null, dueDate: { lt: now } } : {}),
          ...(data.type === 'tasks' && (from || to) ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
        },
        include: {
          project: { select: { name: true } },
          column: { select: { name: true } },
          assignee: { select: { user: { select: { name: true } } } },
          reporter: { select: { user: { select: { name: true } } } },
        },
        orderBy: { id: 'asc' },
        take: PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const t of rows) {
        const overdue = !t.completedAt && t.dueDate && t.dueDate < now;
        await write(csvRow([t.id, t.project.name, t.title, t.column.name, t.priority, t.assignee?.user.name, t.reporter.user.name, t.dueDate?.toISOString().slice(0, 10), t.completedAt, t.createdAt, overdue ? 'yes' : 'no']));
      }
      if (rows.length < PAGE) break;
      cursor = rows[rows.length - 1].id;
    }
  }
}
