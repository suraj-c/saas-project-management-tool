#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Database helper. Migrations and seeding must run as the schema OWNER
 * (MIGRATION_DATABASE_URL), while the API runs as the unprivileged
 * `pmtool_app` role (DATABASE_URL) so Row-Level Security is enforced.
 *
 *   node scripts/db.js migrate   # prisma migrate deploy (+ ensure app role)
 *   node scripts/db.js seed      # demo workspace (idempotent)
 *   node scripts/db.js reset     # DEV ONLY: drop + recreate + migrate + seed
 */
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
require('dotenv').config({ path: resolve(__dirname, '../.env') });

const ownerUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!ownerUrl) {
  console.error('Set MIGRATION_DATABASE_URL (schema owner) or DATABASE_URL');
  process.exit(1);
}
const env = { ...process.env, DATABASE_URL: ownerUrl };
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
const prisma = resolve(__dirname, '../node_modules/.bin/prisma');
const tsx = resolve(__dirname, '../node_modules/.bin/tsx');
const roleSql = resolve(__dirname, '../../infra/postgres/create-app-role.sql');

switch (process.argv[2]) {
  case 'migrate':
    run(prisma, ['db', 'execute', '--file', roleSql, '--url', ownerUrl]);
    run(prisma, ['migrate', 'deploy']);
    break;
  case 'seed':
    run(tsx, [resolve(__dirname, '../prisma/seed.ts')]);
    break;
  case 'reset':
    run(prisma, ['migrate', 'reset', '--force', '--skip-seed']);
    run(prisma, ['db', 'execute', '--file', roleSql, '--url', ownerUrl]);
    run(prisma, ['migrate', 'deploy']);
    run(tsx, [resolve(__dirname, '../prisma/seed.ts')]);
    break;
  default:
    console.error('usage: node scripts/db.js <migrate|seed|reset>');
    process.exit(2);
}
