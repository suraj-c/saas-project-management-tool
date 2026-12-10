import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { EmailService } from '../../common/email/email.module';
import { JOBS, QUEUES } from '../../common/queue/queue.module';
import type { SendNotificationEmailJob } from '../../notifications/jobs/send-email-notification.job';
import { renderNotificationEmail } from '../../notifications/jobs/send-email-notification.job';

export interface SendInvitationJob {
  invitationId: string;
  to: string;
  tenantName: string;
  inviterName: string;
  role: string;
  acceptUrl: string;
}

/**
 * Single worker for the `email` queue. Dispatches by job name so that each
 * queue has exactly one consumer (two @Processor classes on one queue would
 * silently "complete" each other's jobs).
 */
@Processor(QUEUES.email, { concurrency: 5 })
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly email: EmailService) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case JOBS.sendInvitation:
        return this.sendInvitation(job.data as SendInvitationJob);
      case JOBS.sendNotificationEmail:
        return this.sendNotification(job.data as SendNotificationEmailJob);
      default:
        this.logger.warn(`Unknown email job ${job.name}`);
    }
  }

  private async sendInvitation(data: SendInvitationJob): Promise<void> {
    await this.email.send({
      to: data.to,
      subject: `${data.inviterName} invited you to ${data.tenantName}`,
      text: `${data.inviterName} invited you to join the "${data.tenantName}" workspace as ${data.role}.\n\nAccept the invitation: ${data.acceptUrl}\n\nThis link expires in 7 days.`,
      html: `<p>${escape(data.inviterName)} invited you to join the <strong>${escape(data.tenantName)}</strong> workspace as <em>${escape(data.role)}</em>.</p><p><a href="${data.acceptUrl}">Accept the invitation</a></p><p>This link expires in 7 days.</p>`,
      idempotencyKey: `invite:${data.invitationId}`,
    });
  }

  private async sendNotification(data: SendNotificationEmailJob): Promise<void> {
    const { subject, text } = renderNotificationEmail(data);
    await this.email.send({ to: data.to, subject, text, idempotencyKey: `notification:${data.notificationId}` });
  }
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
