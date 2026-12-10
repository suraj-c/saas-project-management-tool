import { ExecutionContext, Inject, Injectable, Module } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule, ThrottlerModuleOptions, ThrottlerStorage } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis from 'ioredis';
import { ENV, Env } from '../../config/env';
import { rateLimitedCounter } from '../metrics/metrics.module';
import { ThrottlerException } from '@nestjs/throttler';

/**
 * Token-bucket style limits per user and per tenant (Redis-backed, shared across pods).
 * Unauthenticated requests fall back to per-IP tracking.
 */
@Injectable()
export class TenantThrottlerGuard extends ThrottlerGuard {
  constructor(
    options: ThrottlerModuleOptions,
    storage: ThrottlerStorage,
    reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
  ) {
    super(options, storage, reflector);
  }

  protected override async getTracker(req: Record<string, any>): Promise<string> {
    if (req.auth?.tenantId) return `tenant:${req.auth.tenantId}:user:${req.auth.userId}`;
    return `ip:${req.ip}`;
  }

  protected override async throwThrottlingException(context: ExecutionContext): Promise<void> {
    const req = context.switchToHttp().getRequest();
    rateLimitedCounter.inc({ tenant_id: req.auth?.tenantId ?? 'anonymous' });
    throw new ThrottlerException();
  }
}

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        throttlers: [
          { name: 'user', ttl: env.RATE_LIMIT_TTL_SECONDS * 1000, limit: env.RATE_LIMIT_PER_USER },
        ],
        storage: new ThrottlerStorageRedisService(new Redis(env.REDIS_URL, { lazyConnect: false })),
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: TenantThrottlerGuard }],
})
export class AppThrottlerModule {}
