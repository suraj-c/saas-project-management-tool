import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { permission } from '../common/rbac/permissions';
import { RealtimeService } from '../realtime/realtime.service';
import { tail } from '../common/lexorank/lexorank';

@Injectable()
export class ColumnService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  private async boardWithProject(ctx: AuthContext, boardId: string) {
    const board = await this.db.forTenant(ctx.tenantId).board.findFirst({ where: { id: boardId }, include: { project: true } });
    if (!board) throw new NotFoundException('Board not found');
    if (!permission.manageProject(ctx, board.project)) throw new ForbiddenException('Only the project owner or an admin can change columns');
    return board;
  }

  async create(ctx: AuthContext, boardId: string, input: { name: string; wipLimit?: number | null; isDone?: boolean; position?: number }) {
    const board = await this.boardWithProject(ctx, boardId);
    const client = this.db.forTenant(ctx.tenantId);
    const count = await client.column.count({ where: { boardId } });
    const position = Math.min(Math.max(input.position ?? count, 0), count);
    const column = await this.db.transaction(ctx.tenantId, async (tx) => {
      await tx.column.updateMany({ where: { boardId, position: { gte: position } }, data: { position: { increment: 1 } } });
      return tx.column.create({
        data: { tenantId: ctx.tenantId, boardId, name: input.name, wipLimit: input.wipLimit ?? null, isDone: input.isDone ?? false, position },
      });
    });
    await this.realtime.toProject(ctx.tenantId, board.projectId, 'column.created', { column });
    return column;
  }

  async update(ctx: AuthContext, id: string, input: { name?: string; wipLimit?: number | null; isDone?: boolean; position?: number }) {
    const existing = await this.db.forTenant(ctx.tenantId).column.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Column not found');
    const board = await this.boardWithProject(ctx, existing.boardId);
    const column = await this.db.transaction(ctx.tenantId, async (tx) => {
      if (input.position !== undefined && input.position !== existing.position) {
        const count = await tx.column.count({ where: { boardId: existing.boardId } });
        const target = Math.min(Math.max(input.position, 0), count - 1);
        if (target > existing.position) {
          await tx.column.updateMany({ where: { boardId: existing.boardId, position: { gt: existing.position, lte: target } }, data: { position: { decrement: 1 } } });
        } else {
          await tx.column.updateMany({ where: { boardId: existing.boardId, position: { gte: target, lt: existing.position } }, data: { position: { increment: 1 } } });
        }
        input = { ...input, position: target };
      }
      return tx.column.update({ where: { id }, data: input });
    });
    await this.realtime.toProject(ctx.tenantId, board.projectId, 'column.updated', { column });
    return column;
  }

  /** Deletes a column, moving its tasks to `reassignToColumnId` (required when the column has tasks). */
  async remove(ctx: AuthContext, id: string, reassignToColumnId?: string): Promise<void> {
    const client = this.db.forTenant(ctx.tenantId);
    const existing = await client.column.findFirst({ where: { id }, include: { _count: { select: { tasks: true } } } });
    if (!existing) throw new NotFoundException('Column not found');
    const board = await this.boardWithProject(ctx, existing.boardId);
    const siblings = await client.column.count({ where: { boardId: existing.boardId } });
    if (siblings <= 1) throw new BadRequestException('A board must keep at least one column');

    await this.db.transaction(ctx.tenantId, async (tx) => {
      if (existing._count.tasks > 0) {
        if (!reassignToColumnId || reassignToColumnId === id) throw new BadRequestException('reassignToColumnId is required when the column contains tasks');
        const target = await tx.column.findFirst({ where: { id: reassignToColumnId, boardId: existing.boardId } });
        if (!target) throw new BadRequestException('Target column must belong to the same board');
        const last = await tx.task.findFirst({ where: { columnId: target.id }, orderBy: { position: 'desc' } });
        const tasks = await tx.task.findMany({ where: { columnId: id }, orderBy: { position: 'asc' } });
        let prev = last?.position ?? null;
        for (const t of tasks) {
          const pos = tail(prev);
          await tx.task.update({ where: { id: t.id }, data: { columnId: target.id, position: pos, completedAt: target.isDone ? t.completedAt ?? new Date() : null } });
          prev = pos;
        }
      }
      await tx.column.delete({ where: { id } });
      await tx.column.updateMany({ where: { boardId: existing.boardId, position: { gt: existing.position } }, data: { position: { decrement: 1 } } });
    });
    await this.realtime.toProject(ctx.tenantId, board.projectId, 'column.deleted', { columnId: id, reassignedTo: reassignToColumnId ?? null });
  }
}
