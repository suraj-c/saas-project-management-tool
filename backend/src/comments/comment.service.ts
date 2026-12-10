import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { ActivityService } from '../activity/activity.service';
import { NotificationService } from '../notifications/notification.service';
import { RealtimeService } from '../realtime/realtime.service';

/** Mention syntax inserted by the UI: `@[Display Name](mid:<membership uuid>)`. */
const MENTION_RE = /@\[[^\]]+\]\(mid:([0-9a-f-]{36})\)/gi;

export function parseMentions(content: string): string[] {
  return Array.from(new Set(Array.from(content.matchAll(MENTION_RE), (m) => m[1].toLowerCase())));
}

@Injectable()
export class CommentService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly activity: ActivityService,
    private readonly notifications: NotificationService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(ctx: AuthContext, taskId: string, content: string) {
    const client = this.db.forTenant(ctx.tenantId);
    const task = await client.task.findFirst({ where: { id: taskId, deletedAt: null } });
    if (!task) throw new NotFoundException('Task not found');

    const comment = await this.db.transaction(ctx.tenantId, async (tx) => {
      const comment = await tx.comment.create({
        data: { tenantId: ctx.tenantId, taskId, authorMembershipId: ctx.membershipId, content },
        include: { author: { include: { user: { select: { name: true, email: true } } } } },
      });
      await this.activity.record(tx, ctx, taskId, 'comment.created', null, { commentId: comment.id });
      return comment;
    });

    const payload = { taskId: task.id, taskTitle: task.title, projectId: task.projectId, boardId: task.boardId, commentId: comment.id };
    const mentioned = parseMentions(content);
    for (const mid of mentioned) await this.notifications.notify(ctx, mid, 'comment.mentioned', payload);
    for (const mid of new Set([task.assigneeMembershipId, task.reporterMembershipId])) {
      if (mid && !mentioned.includes(mid)) await this.notifications.notify(ctx, mid, 'comment.created', payload);
    }
    await this.realtime.toProject(ctx.tenantId, task.projectId, 'comment.created', { taskId, comment });
    return comment;
  }

  async list(ctx: AuthContext, taskId: string) {
    const client = this.db.forTenant(ctx.tenantId);
    const task = await client.task.findFirst({ where: { id: taskId }, select: { id: true } });
    if (!task) throw new NotFoundException('Task not found');
    return client.comment.findMany({
      where: { taskId },
      orderBy: { createdAt: 'asc' },
      include: { author: { include: { user: { select: { name: true, email: true } } } } },
    });
  }
}
