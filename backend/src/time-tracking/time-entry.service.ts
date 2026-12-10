import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext, roleAtLeast } from '../common/auth-context';
import { permission } from '../common/rbac/permissions';
import { AuditLogService } from '../common/audit/audit-log.service';

const entryInclude = {
  task: { select: { id: true, title: true, projectId: true, deletedAt: true, project: { select: { id: true, name: true, ownerMembershipId: true } } } },
  membership: { select: { id: true, user: { select: { name: true, email: true } } } },
} satisfies Prisma.TimeEntryInclude;

export interface TimeEntryFilter {
  projectId?: string;
  taskId?: string;
  membershipId?: string;
  from?: string;
  to?: string;
  limit: number;
  cursor?: string;
}

@Injectable()
export class TimeEntryService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async createManual(ctx: AuthContext, input: { taskId: string; date: string; durationSeconds: number; notes?: string; startTime?: string }) {
    const client = this.db.forTenant(ctx.tenantId);
    const task = await client.task.findFirst({ where: { id: input.taskId, deletedAt: null } });
    if (!task) throw new NotFoundException('Task not found');
    const startedAt = new Date(`${input.date}T${input.startTime ?? '09:00:00'}Z`);
    if (Number.isNaN(startedAt.getTime())) throw new BadRequestException('Invalid date');
    const stoppedAt = new Date(startedAt.getTime() + input.durationSeconds * 1000);
    return client.timeEntry.create({
      data: {
        tenantId: ctx.tenantId,
        userMembershipId: ctx.membershipId,
        taskId: input.taskId,
        startedAt,
        stoppedAt,
        durationSeconds: input.durationSeconds,
        source: 'manual',
        notes: input.notes ?? null,
      },
      include: entryInclude,
    });
  }

  /**
   * Visibility: admins see everything; managers see entries in projects they own
   * plus their own; members/viewers see only their own entries.
   */
  async list(ctx: AuthContext, f: TimeEntryFilter) {
    const where: Prisma.TimeEntryWhereInput = {};
    if (f.projectId) where.task = { projectId: f.projectId };
    if (f.taskId) where.taskId = f.taskId;
    if (f.membershipId) where.userMembershipId = f.membershipId;
    if (f.from || f.to) where.startedAt = { ...(f.from ? { gte: new Date(f.from) } : {}), ...(f.to ? { lt: new Date(f.to) } : {}) };

    if (ctx.role === 'manager') {
      where.OR = [{ userMembershipId: ctx.membershipId }, { task: { project: { ownerMembershipId: ctx.membershipId } } }];
    } else if (!roleAtLeast(ctx.role, 'manager')) {
      where.userMembershipId = ctx.membershipId;
    }

    const rows = await this.db.forTenant(ctx.tenantId).timeEntry.findMany({
      where,
      include: entryInclude,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: f.limit + 1,
      ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > f.limit;
    const items = hasMore ? rows.slice(0, f.limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
  }

  async update(ctx: AuthContext, id: string, input: { durationSeconds?: number; notes?: string | null; date?: string }) {
    const entry = await this.getForMutation(ctx, id);
    const data: Prisma.TimeEntryUncheckedUpdateInput = {};
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.date) {
      const startedAt = new Date(`${input.date}T${entry.startedAt.toISOString().slice(11)}`);
      data.startedAt = startedAt;
      data.stoppedAt = new Date(startedAt.getTime() + (input.durationSeconds ?? entry.durationSeconds ?? 0) * 1000);
    }
    if (input.durationSeconds !== undefined) {
      data.durationSeconds = input.durationSeconds;
      const start = (data.startedAt as Date | undefined) ?? entry.startedAt;
      data.stoppedAt = new Date(start.getTime() + input.durationSeconds * 1000);
    }
    const updated = await this.db.forTenant(ctx.tenantId).timeEntry.update({ where: { id }, data, include: entryInclude });
    if (entry.userMembershipId !== ctx.membershipId) {
      await this.audit.record(ctx.tenantId, ctx, 'time_entry.updated_by_manager', { type: 'time_entry', id }, input);
    }
    return updated;
  }

  async remove(ctx: AuthContext, id: string): Promise<void> {
    const entry = await this.getForMutation(ctx, id);
    await this.db.forTenant(ctx.tenantId).timeEntry.delete({ where: { id } });
    if (entry.userMembershipId !== ctx.membershipId) {
      await this.audit.record(ctx.tenantId, ctx, 'time_entry.deleted_by_manager', { type: 'time_entry', id });
    }
  }

  private async getForMutation(ctx: AuthContext, id: string) {
    const entry = await this.db.forTenant(ctx.tenantId).timeEntry.findFirst({ where: { id }, include: entryInclude });
    if (!entry) throw new NotFoundException('Time entry not found');
    if (!entry.stoppedAt) throw new BadRequestException('Stop the running timer before editing this entry');
    if (!permission.manageTimeEntry(ctx, entry)) throw new ForbiddenException('You cannot modify this time entry');
    return entry;
  }
}
