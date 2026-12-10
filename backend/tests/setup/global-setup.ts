import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * Boots PostgreSQL 16 + Redis 7 via Testcontainers (Docker required) and runs
 * migrations. Set DATABASE_URL_TEST / REDIS_URL_TEST to reuse existing services.
 */
export default async function globalSetup(): Promise<void> {
  const state: { containers: string[] } = { containers: [] };
  let databaseUrl = process.env.DATABASE_URL_TEST;
  let redisUrl = process.env.REDIS_URL_TEST;

  if (!databaseUrl || !redisUrl) {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
    const { GenericContainer } = await import('testcontainers');
    const pg = await new PostgreSqlContainer('postgres:16-alpine').withDatabase('pmtool_test').start();
    const redis = await new GenericContainer('redis:7-alpine').withExposedPorts(6379).start();
    databaseUrl = pg.getConnectionUri();
    redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;
    state.containers = [pg.getId(), redis.getId()];
    (globalThis as Record<string, unknown>).__PMTOOL_CONTAINERS__ = [pg, redis];
  }

  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-secret-test-secret-test-secret';
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent';
  process.env.S3_ENDPOINT = process.env.S3_ENDPOINT ?? '';
  process.env.METRICS_ENABLED = 'false';

  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: databaseUrl } });
  writeFileSync(join(tmpdir(), 'pmtool-test-state.json'), JSON.stringify(state));
}
