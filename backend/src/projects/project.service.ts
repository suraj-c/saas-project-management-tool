import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ProjectStatus } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuditLogService } from '../common/audit/audit-log.service';
import { AuthContext } from '../common/auth-context';
import { permission } from '../common/rbac/permissions';
import { BoardService } from '../boards/board.service';

@Injectable()
export class ProjectService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly audit: AuditLogService,
    private readonly boards: BoardService,
  ) {}

  async create(ctx: AuthContext, input: { name: string; description?: string }) {
    const project = await this.db.transaction(ctx.tenantId, async (tx) => {
      const project = await tx.project.create({
        data: { tenantId: ctx.tenantId, name: input.name, description: input.description ?? '', ownerMembershipId: ctx.membershipId },
      });
      await this.boards.createWithDefaults(tx, ctx.tenantId, project.id, 'Main board');
      return project;
    });
    await this.audit.record(ctx.tenantId, ctx, 'project.created', { type: 'project', id: project.id });
    return this.get(ctx, project.id);
  }

  list(ctx: AuthContext, filter: { status?: ProjectStatus }) {
    return this.db.forTenant(ctx.tenantId).project.findMany({
      where: { deletedAt: null, ...(filter.status ? { status: filter.status } : {}) },
      include: {
        owner: { include: { user: { select: { name: true, email: true } } } },
        boards: { select: { id: true, name: true } },
        _count: { select: { tasks: { where: { deletedAt: null } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async get(ctx: AuthContext, id: string) {
    const project = await this.db.forTenant(ctx.tenantId).project.findFirst({
      where: { id, deletedAt: null },
      include: {
        owner: { include: { user: { select: { name: true, email: true } } } },
        boards: { select: { id: true, name: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  async update(ctx: AuthContext, id: string, input: { name?: string; description?: string; status?: ProjectStatus }) {
    const project = await this.get(ctx, id);
    if (!permission.manageProject(ctx, project)) throw new ForbiddenException('Only the project owner or an admin can modify this project');
    const updated = await this.db.forTenant(ctx.tenantId).project.update({ where: { id }, data: input });
    await this.audit.record(ctx.tenantId, ctx, input.status === 'archived' ? 'project.archived' : 'project.updated', { type: 'project', id }, input);
    return updated;
  }

  async remove(ctx: AuthContext, id: string): Promise<void> {
    const project = await this.get(ctx, id);
    if (!permission.manageProject(ctx, project)) throw new ForbiddenException('Only the project owner or an admin can delete this project');
    await this.db.forTenant(ctx.tenantId).project.update({ where: { id }, data: { deletedAt: new Date(), status: 'archived' } });
    await this.audit.record(ctx.tenantId, ctx, 'project.deleted', { type: 'project', id });
  }
}
