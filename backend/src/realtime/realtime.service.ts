import { Injectable, Module, OnModuleDestroy, OnModuleInit, Logger } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type Redis from 'ioredis';
import { RedisProvider } from '../common/redis/redis.module';
import { realtimeEventsCounter } from '../common/metrics/metrics.module';

export const REALTIME_CHANNEL = 'realtime.events';

export type RealtimeEvent =
  | 'task.created'
  | 'task.updated'
  | 'task.moved'
  | 'task.deleted'
  | 'comment.created'
  | 'column.created'
  | 'column.updated'
  | 'column.deleted'
  | 'notification.created'
  | 'timer.started'
  | 'timer.stopped'
  | 'export.completed'
  | 'export.failed';

export interface RealtimeMessage {
  room: string;
  event: RealtimeEvent;
  payload: unknown;
  at: string;
}

export const rooms = {
  project: (tenantId: string, projectId: string) => `tenant:${tenantId}:project:${projectId}`,
  member: (tenantId: string, membershipId: string) => `tenant:${tenantId}:member:${membershipId}`,
};

/**
 * Publishes domain events to Redis pub/sub. Every API/worker process publishes;
 * every gateway process subscribes and fans out to its connected sockets.
 * Rooms are always tenant-prefixed so events can never cross tenants.
 */
@Injectable()
export class RealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private pub!: Redis;
  private sub!: Redis;
  private readonly handlers = new Set<(msg: RealtimeMessage) => void>();

  constructor(@Inject(RedisProvider) private readonly redis: RedisProvider) {}

  async onModuleInit(): Promise<void> {
    this.pub = this.redis.duplicate();
    this.sub = this.redis.duplicate();
    await this.sub.subscribe(REALTIME_CHANNEL);
    this.sub.on('message', (_channel, raw) => {
      try {
        const msg = JSON.parse(raw) as RealtimeMessage;
        this.handlers.forEach((h) => h(msg));
      } catch (err) {
        this.logger.warn(`Dropped malformed realtime message: ${(err as Error).message}`);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([this.pub?.quit(), this.sub?.quit()]);
  }

  onMessage(handler: (msg: RealtimeMessage) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async publish(room: string, event: RealtimeEvent, payload: unknown): Promise<void> {
    const msg: RealtimeMessage = { room, event, payload, at: new Date().toISOString() };
    realtimeEventsCounter.inc({ event });
    await this.pub.publish(REALTIME_CHANNEL, JSON.stringify(msg));
  }

  toProject(tenantId: string, projectId: string, event: RealtimeEvent, payload: unknown): Promise<void> {
    return this.publish(rooms.project(tenantId, projectId), event, payload);
  }

  toMember(tenantId: string, membershipId: string, event: RealtimeEvent, payload: unknown): Promise<void> {
    return this.publish(rooms.member(tenantId, membershipId), event, payload);
  }
}

@Module({ providers: [RealtimeService], exports: [RealtimeService] })
export class RealtimeServiceModule {}
