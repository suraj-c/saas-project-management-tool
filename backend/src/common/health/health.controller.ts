import { Controller, Get } from '@nestjs/common';
import { Public } from '../decorators';
import { PrismaService } from '../prisma/prisma.service';
import { RedisProvider } from '../redis/redis.module';

@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisProvider,
  ) {}

  @Public()
  @Get('health')
  async health() {
    const checks = { database: 'ok', redis: 'ok' };
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.database = 'fail';
    }
    try {
      await this.redis.client.ping();
    } catch {
      checks.redis = 'fail';
    }
    const ok = Object.values(checks).every((v) => v === 'ok');
    return { status: ok ? 'ok' : 'degraded', checks, timestamp: new Date().toISOString() };
  }
}
