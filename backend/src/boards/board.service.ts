import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { permission } from '../common/rbac/permissions';
import { boardLoadDuration } from '../common/metrics/metrics.module';

export const DEFAULT_COLUMNS = [
  { name: 'To Do', isDone: false },
  { name: 'In Progress', isDone: false },
  { name: 'Done', isDone: true },
];

@Injectable()
export class BoardService {
  constructor(private readonly db: TenantAwarePrismaService) {}

  async createWithDefaults(tx: Prisma.TransactionClient, tenantId: string, projectId: string, name: string) {
    const board = await tx.board.create({ data: { tenantId, projectId, name } });
    await tx.column.createMany({
      data: DEFAULT_COLUMNS.map((c, i) => ({ tenantId, boardId: board.id, name: c.name, isDone: c.isDone, position: i })),
    });
    return board;
  }

  async create(ctx: AuthContext, projectId: string, input: { name: string }) {
    const project = await this.db.forTenant(ctx.tenantId).project.findFirst({ where: { id: projectId, deletedAt: null } });
    if (!project) throw new NotFoundException('Project not found');
    if (!permission.manageProject(ctx, project)) throw new ForbiddenException('Only the project owner or an admin can add boards');
    const board = await this.db.transaction(ctx.tenantId, (tx) => this.createWithDefaults(tx, ctx.tenantId, projectId, input.name));
    return this.get(ctx, board.id);
  }

  listForProject(ctx: AuthContext, projectId: string) {
    return this.db.forTenant(ctx.tenantId).board.findMany({
      where: { projectId, project: { deletedAt: null } },
      include: { columns: { orderBy: { position: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Board with ordered columns and their non-deleted tasks (ordered by LexoRank position). */
  async get(ctx: AuthContext, id: string) {
    const end = boardLoadDuration.startTimer();
    try {
      const board = await this.db.forTenant(ctx.tenantId).board.findFirst({
        where: { id, project: { deletedAt: null } },
        include: {
          project: { select: { id: true, name: true, ownerMembershipId: true, status: true } },
          columns: {
            orderBy: { position: 'asc' },
            include: {
              tasks: {
                where: { deletedAt: null },
                orderBy: { position: 'asc' },
                include: {
                  assignee: { include: { user: { select: { name: true, email: true } } } },
                  _count: { select: { comments: true } },
                },
              },
            },
          },
        },
      });
      if (!board) throw new NotFoundException('Board not found');
      return board;
    } finally {
      end();
    }
  }

  async update(ctx: AuthContext, id: string, input: { name: string }) {
    const board = await this.db.forTenant(ctx.tenantId).board.findFirst({ where: { id }, include: { project: true } });
    if (!board) throw new NotFoundException('Board not found');
    if (!permission.manageProject(ctx, board.project)) throw new ForbiddenException('Only the project owner or an admin can rename boards');
    return this.db.forTenant(ctx.tenantId).board.update({ where: { id }, data: input });
  }
}
