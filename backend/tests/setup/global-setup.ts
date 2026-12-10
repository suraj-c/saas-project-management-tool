import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Boots PostgreSQL 16 + Redis 7 via Testcontainers (Docker required) and runs
 * migrations as the schema owner. The app under test then connects as the
 * unprivileged `pmtool_app` role so Row-Level Security is actually enforced.
 * Set DATABASE_URL_TEST (owner URL) / REDIS_URL_TEST to reuse existing services.
 */
export default async function globalSetup(): Promise<void> {
  let ownerUrl = process.env.DATABASE_URL_TEST;
  let redisUrl = process.env.REDIS_URL_TEST;

  if (!ownerUrl || !redisUrl) {
    const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
    const { GenericContainer } = await import('testcontainers');
    const pg = await new PostgreSqlContainer('postgres:16-alpine').withDatabase('pmtool_test').start();
    const redis = await new GenericContainer('redis:7-alpine').withExposedPorts(6379).start();
    ownerUrl = pg.getConnectionUri();
    redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;
    (globalThis as Record<string, unknown>).__PMTOOL_CONTAINERS__ = [pg, redis];
  }

  const roleSql = resolve(__dirname, '../../../infra/postgres/create-app-role.sql');
  const prisma = resolve(__dirname, '../../node_modules/.bin/prisma');
  const env = { ...process.env, DATABASE_URL: ownerUrl };
  execSync(`"${prisma}" db execute --file "${roleSql}" --url "${ownerUrl}"`, { stdio: 'inherit', env });
  execSync(`"${prisma}" migrate deploy`, { stdio: 'inherit', env });

  const appUrl = new URL(ownerUrl);
  appUrl.username = 'pmtool_app';
  appUrl.password = 'pmtool_app';

  process.env.DATABASE_URL = appUrl.toString();
  process.env.MIGRATION_DATABASE_URL = ownerUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-secret-test-secret-test-secret';
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent';
  process.env.S3_ENDPOINT = process.env.S3_ENDPOINT ?? '';
  process.env.METRICS_ENABLED = 'false';
}
