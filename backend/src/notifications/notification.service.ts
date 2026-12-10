import { Inject, Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AuthContext } from '../common/auth-context';
import { RealtimeService } from '../realtime/realtime.service';
import { JOBS, QUEUES } from '../common/queue/queue.module';
import { ENV, Env } from '../config/env';
import { SendNotificationEmailJob } from './jobs/send-email-notification.job';

export type NotificationEvent = 'task.assigned' | 'comment.mentioned' | 'comment.created';

@Injectable()
export class NotificationService {
  constructor(
    private readonly db: TenantAwarePrismaService,
    private readonly realtime: RealtimeService,
    @InjectQueue(QUEUES.email) private readonly emailQueue: Queue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Creates a notification row, pushes it over WebSocket to the recipient and
   * enqueues an email when the recipient's preferences allow it.
   */
  async notify(ctx: AuthContext, recipientMembershipId: string, eventType: NotificationEvent, payload: Record<string, unknown>) {
    if (recipientMembershipId === ctx.membershipId) return null; // never notify yourself
    const client = this.db.forTenant(ctx.tenantId);
    const recipient = await client.membership.findFirst({
      where: { id: recipientMembershipId, status: 'active' },
      include: { user: { select: { email: true, name: true, notificationPreferences: true } } },
    });
    if (!recipient) return null;
    const prefs = { email: true, inApp: true, ...(recipient.user.notificationPreferences as Record<string, boolean>) };
    const channels = ['in_app', ...(prefs.email ? ['email'] : [])];

    const notification = await client.notification.create({
      data: {
        tenantId: ctx.tenantId,
        recipientMembershipId,
        eventType,
        payload: { ...payload, actorName: ctx.name, actorMembershipId: ctx.membershipId } as Prisma.InputJsonValue,
        deliveredChannels: channels,
      },
    });

    await this.realtime.toMember(ctx.tenantId, recipientMembershipId, 'notification.created', { notification });

    if (prefs.email) {
      await this.emailQueue.add(
        JOBS.sendNotificationEmail,
        {
          notificationId: notification.id,
          to: recipient.user.email,
          recipientName: recipient.user.name,
          eventType,
          payload: notification.payload as Record<string, unknown>,
          webUrl: this.env.PUBLIC_WEB_URL.replace(/\/$/, ''),
        } satisfies SendNotificationEmailJob,
        { jobId: `notification-email:${notification.id}` },
      );
    }
    return notification;
  }

  list(ctx: AuthContext, opts: { unreadOnly?: boolean; limit: number }) {
    return this.db.forTenant(ctx.tenantId).notification.findMany({
      where: { recipientMembershipId: ctx.membershipId, ...(opts.unreadOnly ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: opts.limit,
    });
  }

  unreadCount(ctx: AuthContext) {
    return this.db.forTenant(ctx.tenantId).notification.count({ where: { recipientMembershipId: ctx.membershipId, readAt: null } });
  }

  async markRead(ctx: AuthContext, id: string) {
    const r = await this.db.forTenant(ctx.tenantId).notification.updateMany({
      where: { id, recipientMembershipId: ctx.membershipId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: r.count };
  }

  async markAllRead(ctx: AuthContext) {
    const r = await this.db.forTenant(ctx.tenantId).notification.updateMany({
      where: { recipientMembershipId: ctx.membershipId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: r.count };
  }
}
