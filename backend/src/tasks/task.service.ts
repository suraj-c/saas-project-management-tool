import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TaskPriority } from '@prisma/client';
import { TenantAwarePrismaService, Tx } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { permission } from '../common/rbac/permissions';
import { between, needsRebalance, rebalance, tail } from '../common/lexorank/lexorank';
import { ActivityService } from '../activity/activity.service';
import { NotificationService } from '../notifications/notification.service';
import { RealtimeService } from '../realtime/realtime.service';
import { taskMoveDuration } from '../common/metrics/metrics.module';

export interface CreateTaskInput {
  title: string;
  description?: string;
  columnId?: string;
  boardId?: string;
  assigneeMembershipId?: string | null;
  dueDate?: string | null;
  priority?: TaskPriority;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  assigneeMembershipId?: string | null;
  dueDate?: string | null;
  priority?: TaskPriority;
  /** Move: target column (defaults to current column when only reordering). */
  columnId?: string;
  /** Move: place directly after this task; `null` places at the top of the column. */
  afterTaskId?: string | null;
}

const taskInclude = {
  assignee: { include: { user: { select: { name: true, email: true } } } },
  reporter: { include: { user: { select: { name: true, email: true } } } },
  column: { select: { id: true, name: true, isDone: true } },
  project: { select: { id: true, name: true, ownerMembershipId: true } },
} satisfies Prisma.TaskInclude;

@Injectable()
export class TaskService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly activity: ActivityService,
    private readonly notifications: NotificationService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(ctx: AuthContext, projectId: string, input: CreateTaskInput) {
    const client = this.db.forTenant(ctx.tenantId);
    const project = await client.project.findFirst({ where: { id: projectId, deletedAt: null } });
    if (!project) throw new NotFoundException('Project not found');
    if (project.status === 'archived') throw new BadRequestException('Project is archived');

    const column = input.columnId
      ? await client.column.findFirst({ where: { id: input.columnId, board: { projectId } } })
      : await client.column.findFirst({
          where: { board: { projectId, ...(input.boardId ? { id: input.boardId } : {}) } },
          orderBy: [{ board: { createdAt: 'asc' } }, { position: 'asc' }],
        });
    if (!column) throw new BadRequestException('Column not found in this project');
    if (input.assigneeMembershipId) await this.assertActiveMember(ctx, input.assigneeMembershipId);

    const task = await this.db.transaction(ctx.tenantId, async (tx) => {
      const last = await tx.task.findFirst({ where: { columnId: column.id, deletedAt: null }, orderBy: { position: 'desc' } });
      const task = await tx.task.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          boardId: column.boardId,
          columnId: column.id,
          title: input.title,
          description: input.description ?? '',
          assigneeMembershipId: input.assigneeMembershipId ?? null,
          reporterMembershipId: ctx.membershipId,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          priority: input.priority ?? 'medium',
          position: tail(last?.position),
          completedAt: column.isDone ? new Date() : null,
        },
        include: taskInclude,
      });
      await this.activity.record(tx, ctx, task.id, 'task.created', null, this.snapshot(task));
      return task;
    });

    if (task.assigneeMembershipId) {
      await this.notifications.notify(ctx, task.assigneeMembershipId, 'task.assigned', this.notificationPayload(task));
    }
    await this.realtime.toProject(ctx.tenantId, projectId, 'task.created', { task });
    return task;
  }

  list(ctx: AuthContext, projectId: string, filter: { columnId?: string; assigneeMembershipId?: string; includeDeleted?: boolean }) {
    return this.db.forTenant(ctx.tenantId).task.findMany({
      where: {
        projectId,
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
        ...(filter.columnId ? { columnId: filter.columnId } : {}),
        ...(filter.assigneeMembershipId ? { assigneeMembershipId: filter.assigneeMembershipId } : {}),
      },
      include: taskInclude,
      orderBy: [{ columnId: 'asc' }, { position: 'asc' }],
    });
  }

  async get(ctx: AuthContext, id: string) {
    const task = await this.db.forTenant(ctx.tenantId).task.findFirst({
      where: { id },
      include: {
        ...taskInclude,
        comments: { orderBy: { createdAt: 'asc' }, include: { author: { include: { user: { select: { name: true, email: true } } } } } },
        activities: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }

  async update(ctx: AuthContext, id: string, input: UpdateTaskInput) {
    const client = this.db.forTenant(ctx.tenantId);
    const existing = await client.task.findFirst({ where: { id, deletedAt: null }, include: taskInclude });
    if (!existing) throw new NotFoundException('Task not found');
    if (!permission.updateTask(ctx, existing)) throw new ForbiddenException('You can only edit tasks assigned to or created by you');
    if (input.assigneeMembershipId) await this.assertActiveMember(ctx, input.assigneeMembershipId);

    const isMove = input.columnId !== undefined || input.afterTaskId !== undefined;
    const endMove = isMove ? taskMoveDuration.startTimer() : undefined;

    const updated = await this.db.transaction(ctx.tenantId, async (tx) => {
      const data: Prisma.TaskUncheckedUpdateInput = {};
      if (input.title !== undefined) data.title = input.title;
      if (input.description !== undefined) data.description = input.description;
      if (input.priority !== undefined) data.priority = input.priority;
      if (input.dueDate !== undefined) data.dueDate = input.dueDate ? new Date(input.dueDate) : null;
      if (input.assigneeMembershipId !== undefined) data.assigneeMembershipId = input.assigneeMembershipId;

      if (isMove) {
        const targetColumnId = input.columnId ?? existing.columnId;
        const column = await tx.column.findFirst({ where: { id: targetColumnId, board: { projectId: existing.projectId } } });
        if (!column) throw new BadRequestException('Target column not found in this project');
        data.columnId = column.id;
        data.boardId = column.boardId;
        data.position = await this.positionAfter(tx, column.id, id, input.afterTaskId ?? null);
        if (column.isDone && !existing.completedAt) data.completedAt = new Date();
        if (!column.isDone) data.completedAt = null;
        if (column.wipLimit && column.id !== existing.columnId) {
          const count = await tx.task.count({ where: { columnId: column.id, deletedAt: null } });
          if (count >= column.wipLimit) throw new BadRequestException(`Column "${column.name}" has reached its WIP limit (${column.wipLimit})`);
        }
      }

      const task = await tx.task.update({ where: { id }, data, include: taskInclude });
      const action = isMove && existing.columnId !== task.columnId ? 'task.moved' : input.assigneeMembershipId !== undefined && input.assigneeMembershipId !== existing.assigneeMembershipId ? 'task.assigned' : 'task.updated';
      await this.activity.record(tx, ctx, id, action, this.snapshot(existing), this.snapshot(task));

      if (needsRebalance(task.position)) await this.rebalanceColumn(tx, task.columnId);
      return task;
    });
    endMove?.();

    if (updated.assigneeMembershipId && updated.assigneeMembershipId !== existing.assigneeMembershipId) {
      await this.notifications.notify(ctx, updated.assigneeMembershipId, 'task.assigned', this.notificationPayload(updated));
    }
    await this.realtime.toProject(ctx.tenantId, updated.projectId, existing.columnId !== updated.columnId ? 'task.moved' : 'task.updated', {
      task: updated,
      fromColumnId: existing.columnId,
    });
    return updated;
  }

  async remove(ctx: AuthContext, id: string): Promise<void> {
    const client = this.db.forTenant(ctx.tenantId);
    const existing = await client.task.findFirst({ where: { id, deletedAt: null }, include: taskInclude });
    if (!existing) throw new NotFoundException('Task not found');
    if (!permission.deleteTask(ctx, existing)) throw new ForbiddenException('Only managers, admins or the task creator can delete this task');
    // Soft delete: time entries keep referencing the task for historical reporting (FR-019).
    await this.db.transaction(ctx.tenantId, async (tx) => {
      await tx.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.activity.record(tx, ctx, id, 'task.deleted', this.snapshot(existing), null);
    });
    await this.realtime.toProject(ctx.tenantId, existing.projectId, 'task.deleted', { taskId: id, columnId: existing.columnId });
  }

  /** Computes a LexoRank position directly after `afterTaskId` (or at the head when null) within a column. */
  private async positionAfter(tx: Tx, columnId: string, movingTaskId: string, afterTaskId: string | null): Promise<string> {
    const ordered = await tx.task.findMany({
      where: { columnId, deletedAt: null, id: { not: movingTaskId } },
      orderBy: { position: 'asc' },
      select: { id: true, position: true },
    });
    if (afterTaskId === null) return between(null, ordered[0]?.position ?? null);
    const idx = ordered.findIndex((t) => t.id === afterTaskId);
    if (idx < 0) throw new BadRequestException('afterTaskId must reference a task in the target column');
    return between(ordered[idx].position, ordered[idx + 1]?.position ?? null);
  }

  private async rebalanceColumn(tx: Tx, columnId: string): Promise<void> {
    const ordered = await tx.task.findMany({ where: { columnId, deletedAt: null }, orderBy: { position: 'asc' }, select: { id: true } });
    const keys = rebalance(ordered.length);
    for (let i = 0; i < ordered.length; i++) {
      await tx.task.update({ where: { id: ordered[i].id }, data: { position: keys[i] } });
    }
  }

  private async assertActiveMember(ctx: AuthContext, membershipId: string): Promise<void> {
    const m = await this.db.forTenant(ctx.tenantId).membership.findFirst({ where: { id: membershipId, status: 'active' }, select: { id: true } });
    if (!m) throw new BadRequestException('Assignee is not an active member of this workspace');
  }

  private snapshot(t: { title: string; description: string; columnId: string; assigneeMembershipId: string | null; dueDate: Date | null; priority: TaskPriority; position: string }) {
    return {
      title: t.title,
      description: t.description,
      columnId: t.columnId,
      assigneeMembershipId: t.assigneeMembershipId,
      dueDate: t.dueDate?.toISOString() ?? null,
      priority: t.priority,
      position: t.position,
    };
  }

  notificationPayload(task: { id: string; title: string; projectId: string; boardId: string }) {
    return { taskId: task.id, taskTitle: task.title, projectId: task.projectId, boardId: task.boardId };
  }
}
