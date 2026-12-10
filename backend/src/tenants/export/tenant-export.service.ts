import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PassThrough } from 'node:stream';
import { TenantAwarePrismaService } from '../../common/prisma/tenant-aware-prisma.service';
import { StorageService } from '../../common/storage/storage.module';
import { JOBS, QUEUES } from '../../common/queue/queue.module';
import { AuditLogService } from '../../common/audit/audit-log.service';
import { RealtimeService } from '../../realtime/realtime.service';
import { AuthContext } from '../../common/auth-context';
import { toCsv } from '../../reports/csv';

export interface TenantExportJob {
  exportId: string;
  tenantId: string;
}

/**
 * Workspace dump (FR-026 data portability): a JSON bundle containing every
 * tenant entity plus CSV renderings of tasks, time entries and projects.
 * Enqueued on the shared `exports` queue; executed by ExportProcessor.
 */
@Injectable()
export class TenantExportService {
  private readonly logger = new Logger(TenantExportService.name);

  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
    private readonly storage: StorageService,
    private readonly realtime: RealtimeService,
    @InjectQueue(QUEUES.exports) private readonly queue: Queue,
  ) {}

  async request(ctx: AuthContext) {
    const exp = await this.db.forTenant(ctx.tenantId).export.create({
      data: { tenantId: ctx.tenantId, requestedByMembershipId: ctx.membershipId, type: 'tenant-dump', filters: {} },
    });
    await this.queue.add(JOBS.tenantExport, { exportId: exp.id, tenantId: ctx.tenantId } satisfies TenantExportJob, {
      jobId: `tenant-export:${exp.id}`,
    });
    await this.audit.record(ctx.tenantId, ctx, 'tenant.export_requested', { type: 'export', id: exp.id });
    return exp;
  }

  /** Executed by the worker. */
  async run({ exportId, tenantId }: TenantExportJob): Promise<void> {
    const client = this.db.forTenant(tenantId);
    const exp = await client.export.update({ where: { id: exportId }, data: { status: 'running' } });
    try {
      const [tenant, memberships, projects, boards, columns, tasks, comments, timeEntries] = await Promise.all([
        client.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
        client.membership.findMany({ include: { user: { select: { email: true, name: true } } } }),
        client.project.findMany(),
        client.board.findMany(),
        client.column.findMany(),
        client.task.findMany(),
        client.comment.findMany(),
        client.timeEntry.findMany(),
      ]);
      const bundle = {
        exportedAt: new Date().toISOString(),
        tenant,
        memberships,
        projects,
        boards,
        columns,
        tasks,
        comments,
        timeEntries,
        csv: {
          tasks: toCsv(tasks as unknown as Record<string, unknown>[]),
          timeEntries: toCsv(timeEntries as unknown as Record<string, unknown>[]),
          projects: toCsv(projects as unknown as Record<string, unknown>[]),
        },
      };
      const key = this.storage.tenantKey(tenantId, 'exports', `${exportId}-workspace.json`);
      const stream = new PassThrough();
      const upload = this.storage.uploadStream(key, stream, 'application/json');
      stream.end(JSON.stringify(bundle));
      await upload;
      await client.export.update({
        where: { id: exportId },
        data: { status: 'completed', fileKey: key, completedAt: new Date() },
      });
      await this.realtime.toMember(tenantId, exp.requestedByMembershipId, 'export.completed', { exportId, type: 'tenant-dump' });
    } catch (err) {
      this.logger.error(`tenant export ${exportId} failed: ${(err as Error).message}`);
      await client.export.update({ where: { id: exportId }, data: { status: 'failed', error: (err as Error).message } });
      await this.realtime.toMember(tenantId, exp.requestedByMembershipId, 'export.failed', { exportId });
      throw err;
    }
  }
}
