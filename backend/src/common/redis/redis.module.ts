import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { ENV, Env } from '../../config/env';

export const REDIS = Symbol('REDIS');

@Injectable()
export class RedisProvider implements OnModuleDestroy {
  readonly client: Redis;
  constructor(@Inject(ENV) env: Env) {
    this.client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  }
  duplicate(): Redis {
    return this.client.duplicate();
  }
  async onModuleDestroy(): Promise<void> {
    await this.client.quit().catch(() => undefined);
  }
}

@Global()
@Module({
  providers: [RedisProvider, { provide: REDIS, useFactory: (p: RedisProvider) => p.client, inject: [RedisProvider] }],
  exports: [RedisProvider, REDIS],
})
export class RedisModule {}
