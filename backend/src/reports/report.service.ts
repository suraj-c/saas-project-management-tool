import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext, roleAtLeast } from '../common/auth-context';
import { reportDuration } from '../common/metrics/metrics.module';

export interface ReportFilters {
  projectId?: string;
  membershipId?: string;
  from?: Date;
  to?: Date;
}

/**
 * Report aggregations. All queries run inside a tenant transaction so RLS
 * applies even to raw SQL. Members are forced into "personal" scope
 * (their own tasks and time) by {@link ReportService.scope}.
 */
@Injectable()
export class ReportService {
  constructor(private readonly db: TenantAwarePrismaService) {}

  /** Applies role policy: admins/managers may filter freely; members only see themselves. */
  scope(ctx: AuthContext, f: ReportFilters): ReportFilters & { personal: boolean } {
    if (roleAtLeast(ctx.role, 'manager')) return { ...f, personal: false };
    return { ...f, membershipId: ctx.membershipId, personal: true };
  }

  async summary(ctx: AuthContext, raw: ReportFilters) {
    const end = reportDuration.startTimer({ report: 'summary' });
    const f = this.scope(ctx, raw);
    try {
      return await this.db.transaction(ctx.tenantId, async (tx) => {
        const [tasksCompleted, hours, activeProjects, overdueTasks, openTasks] = await Promise.all([
          tx.task.count({
            where: {
              deletedAt: null,
              completedAt: { not: null, ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) },
              ...(f.projectId ? { projectId: f.projectId } : {}),
              ...(f.membershipId ? { assigneeMembershipId: f.membershipId } : {}),
            },
          }),
          tx.timeEntry.aggregate({
            _sum: { durationSeconds: true },
            where: {
              stoppedAt: { not: null },
              ...(f.from || f.to ? { startedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } } : {}),
              ...(f.projectId ? { task: { projectId: f.projectId } } : {}),
              ...(f.membershipId ? { userMembershipId: f.membershipId } : {}),
            },
          }),
          tx.project.count({ where: { deletedAt: null, status: 'active', ...(f.projectId ? { id: f.projectId } : {}) } }),
          tx.task.count({
            where: {
              deletedAt: null,
              completedAt: null,
              dueDate: { lt: new Date() },
              ...(f.projectId ? { projectId: f.projectId } : {}),
              ...(f.membershipId ? { assigneeMembershipId: f.membershipId } : {}),
            },
          }),
          tx.task.count({
            where: {
              deletedAt: null,
              completedAt: null,
              ...(f.projectId ? { projectId: f.projectId } : {}),
              ...(f.membershipId ? { assigneeMembershipId: f.membershipId } : {}),
            },
          }),
        ]);
        return {
          scope: f.personal ? 'personal' : 'workspace',
          tasksCompleted,
          openTasks,
          hoursLogged: Math.round(((hours._sum.durationSeconds ?? 0) / 3600) * 100) / 100,
          activeProjects,
          overdueTasks,
        };
      });
    } finally {
      end();
    }
  }

  /** Tasks completed per day in range. */
  async tasksCompleted(ctx: AuthContext, raw: ReportFilters) {
    const end = reportDuration.startTimer({ report: 'tasks_completed' });
    const f = this.scope(ctx, raw);
    try {
      const rows = await this.db.transaction(ctx.tenantId, (tx) =>
        tx.$queryRaw<{ day: Date; count: bigint }[]>`
          SELECT date_trunc('day', completed_at) AS day, count(*)::bigint AS count
          FROM tasks
          WHERE deleted_at IS NULL AND completed_at IS NOT NULL
            ${f.from ? Prisma.sql`AND completed_at >= ${f.from}` : Prisma.empty}
            ${f.to ? Prisma.sql`AND completed_at < ${f.to}` : Prisma.empty}
            ${f.projectId ? Prisma.sql`AND project_id = ${f.projectId}::uuid` : Prisma.empty}
            ${f.membershipId ? Prisma.sql`AND assignee_membership_id = ${f.membershipId}::uuid` : Prisma.empty}
          GROUP BY 1 ORDER BY 1`,
      );
      return { scope: f.personal ? 'personal' : 'workspace', series: rows.map((r) => ({ day: r.day.toISOString().slice(0, 10), count: Number(r.count) })) };
    } finally {
      end();
    }
  }

  /** Hours logged grouped by member and by project. */
  async hoursLogged(ctx: AuthContext, raw: ReportFilters) {
    const end = reportDuration.startTimer({ report: 'hours_logged' });
    const f = this.scope(ctx, raw);
    const where = Prisma.sql`
      te.stopped_at IS NOT NULL
      ${f.from ? Prisma.sql`AND te.started_at >= ${f.from}` : Prisma.empty}
      ${f.to ? Prisma.sql`AND te.started_at < ${f.to}` : Prisma.empty}
      ${f.projectId ? Prisma.sql`AND t.project_id = ${f.projectId}::uuid` : Prisma.empty}
      ${f.membershipId ? Prisma.sql`AND te.user_membership_id = ${f.membershipId}::uuid` : Prisma.empty}`;
    try {
      return await this.db.transaction(ctx.tenantId, async (tx) => {
        const byMember = await tx.$queryRaw<{ membership_id: string; name: string; seconds: bigint }[]>`
          SELECT te.user_membership_id AS membership_id, u.name, COALESCE(SUM(te.duration_seconds), 0)::bigint AS seconds
          FROM time_entries te
          JOIN tasks t ON t.id = te.task_id
          JOIN memberships m ON m.id = te.user_membership_id
          JOIN users u ON u.id = m.user_id
          WHERE ${where}
          GROUP BY 1, 2 ORDER BY 3 DESC`;
        const byProject = await tx.$queryRaw<{ project_id: string; name: string; seconds: bigint }[]>`
          SELECT t.project_id, p.name, COALESCE(SUM(te.duration_seconds), 0)::bigint AS seconds
          FROM time_entries te
          JOIN tasks t ON t.id = te.task_id
          JOIN projects p ON p.id = t.project_id
          WHERE ${where}
          GROUP BY 1, 2 ORDER BY 3 DESC`;
        const byDay = await tx.$queryRaw<{ day: Date; seconds: bigint }[]>`
          SELECT date_trunc('day', te.started_at) AS day, COALESCE(SUM(te.duration_seconds), 0)::bigint AS seconds
          FROM time_entries te
          JOIN tasks t ON t.id = te.task_id
          WHERE ${where}
          GROUP BY 1 ORDER BY 1`;
        const h = (s: bigint) => Math.round((Number(s) / 3600) * 100) / 100;
        return {
          scope: f.personal ? 'personal' : 'workspace',
          byMember: byMember.map((r) => ({ membershipId: r.membership_id, name: r.name, hours: h(r.seconds) })),
          byProject: byProject.map((r) => ({ projectId: r.project_id, name: r.name, hours: h(r.seconds) })),
          byDay: byDay.map((r) => ({ day: r.day.toISOString().slice(0, 10), hours: h(r.seconds) })),
        };
      });
    } finally {
      end();
    }
  }

  async overdueTasks(ctx: AuthContext, raw: ReportFilters, limit = 100) {
    const end = reportDuration.startTimer({ report: 'overdue' });
    const f = this.scope(ctx, raw);
    try {
      const items = await this.db.forTenant(ctx.tenantId).task.findMany({
        where: {
          deletedAt: null,
          completedAt: null,
          dueDate: { lt: new Date() },
          ...(f.projectId ? { projectId: f.projectId } : {}),
          ...(f.membershipId ? { assigneeMembershipId: f.membershipId } : {}),
        },
        include: {
          project: { select: { id: true, name: true } },
          assignee: { include: { user: { select: { name: true } } } },
          column: { select: { name: true } },
        },
        orderBy: { dueDate: 'asc' },
        take: limit,
      });
      return { scope: f.personal ? 'personal' : 'workspace', items };
    } finally {
      end();
    }
  }

  /** Project progress: done vs total per active project (used by the dashboard). */
  async projectProgress(ctx: AuthContext, raw: ReportFilters) {
    const f = this.scope(ctx, raw);
    const rows = await this.db.transaction(ctx.tenantId, (tx) =>
      tx.$queryRaw<{ project_id: string; name: string; total: bigint; done: bigint }[]>`
        SELECT p.id AS project_id, p.name,
               count(t.id)::bigint AS total,
               count(t.id) FILTER (WHERE t.completed_at IS NOT NULL)::bigint AS done
        FROM projects p
        LEFT JOIN tasks t ON t.project_id = p.id AND t.deleted_at IS NULL
          ${f.membershipId ? Prisma.sql`AND t.assignee_membership_id = ${f.membershipId}::uuid` : Prisma.empty}
        WHERE p.deleted_at IS NULL AND p.status = 'active'
          ${f.projectId ? Prisma.sql`AND p.id = ${f.projectId}::uuid` : Prisma.empty}
        GROUP BY p.id, p.name ORDER BY p.name`,
    );
    return rows.map((r) => ({ projectId: r.project_id, name: r.name, total: Number(r.total), done: Number(r.done) }));
  }
}
