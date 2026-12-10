import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ENV, Env } from '../../config/env';

export const QUEUES = {
  email: 'email',
  exports: 'exports',
} as const;

export const JOBS = {
  sendInvitation: 'send-invitation',
  sendNotificationEmail: 'send-notification-email',
  exportReport: 'export-report',
  tenantExport: 'tenant-export',
} as const;

function parseRedisUrl(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password || undefined,
    db: u.pathname && u.pathname !== '/' ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
  };
}

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        connection: parseRedisUrl(env.REDIS_URL),
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      }),
    }),
    BullModule.registerQueue({ name: QUEUES.email }, { name: QUEUES.exports }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
