/* eslint-disable no-console */
/**
 * Demo seed for local development and preview environments.
 *
 * Creates the "Acme Demo" workspace with one account per role, a project with
 * a board, tasks in every column, comments and time entries. Idempotent: skips
 * when the demo tenant already exists.
 *
 *   admin@demo.local / manager@demo.local / member@demo.local / viewer@demo.local
 *   password: DemoPassw0rd!
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { between, tail } from '../src/common/lexorank/lexorank';

const prisma = new PrismaClient();
export const DEMO_PASSWORD = 'DemoPassw0rd!';
export const DEMO_SLUG = 'acme-demo';

async function main(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', TRUE)`;
    const existing = await tx.tenant.findUnique({ where: { slug: DEMO_SLUG } });
    if (existing) {
      console.log(`Demo tenant already present (${existing.id}); skipping seed.`);
      return;
    }
    const hashed = await bcrypt.hash(DEMO_PASSWORD, 10);
    const tenant = await tx.tenant.create({ data: { name: 'Acme Demo', slug: DEMO_SLUG, plan: 'trial' } });
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, TRUE)`;

    const people = [
      { email: 'admin@demo.local', name: 'Ada Admin', role: 'admin' as const },
      { email: 'manager@demo.local', name: 'Max Manager', role: 'manager' as const },
      { email: 'member@demo.local', name: 'Mia Member', role: 'member' as const },
      { email: 'viewer@demo.local', name: 'Vic Viewer', role: 'viewer' as const },
    ];
    const memberships: Record<string, string> = {};
    for (const p of people) {
      const user = await tx.user.upsert({
        where: { email: p.email },
        update: {},
        create: { email: p.email, name: p.name, hashedPassword: hashed },
      });
      const m = await tx.membership.create({
        data: { tenantId: tenant.id, userId: user.id, role: p.role, status: 'active', acceptedAt: new Date() },
      });
      memberships[p.role] = m.id;
    }

    const project = await tx.project.create({
      data: { tenantId: tenant.id, name: 'Website Relaunch', description: 'Q1 marketing site rebuild', ownerMembershipId: memberships.manager },
    });
    const board = await tx.board.create({ data: { tenantId: tenant.id, projectId: project.id, name: 'Main board' } });
    const cols = await Promise.all(
      [
        { name: 'To Do', isDone: false, position: 0 },
        { name: 'In Progress', isDone: false, position: 1 },
        { name: 'Done', isDone: true, position: 2 },
      ].map((c) => tx.column.create({ data: { tenantId: tenant.id, boardId: board.id, ...c } })),
    );
    const [todo, doing, done] = cols;
    const day = 86_400_000;
    const ago = (d: number) => new Date(Date.now() - d * day);
    const ymd = (d: Date) => d.toISOString().slice(0, 10);

    const specs = [
      { col: todo, title: 'Write homepage copy', assignee: memberships.member, priority: 'high', due: ago(-3) },
      { col: todo, title: 'Collect brand assets', assignee: memberships.manager, priority: 'medium', due: ago(-7) },
      { col: todo, title: 'Fix broken contact form', assignee: memberships.member, priority: 'urgent', due: ago(2) }, // overdue
      { col: doing, title: 'Design new navigation', assignee: memberships.member, priority: 'high', due: ago(-1) },
      { col: doing, title: 'Set up analytics', assignee: memberships.manager, priority: 'low', due: ago(-10) },
      { col: done, title: 'Kick-off meeting', assignee: memberships.manager, priority: 'medium', due: ago(12), completed: ago(12) },
      { col: done, title: 'Audit current site', assignee: memberships.member, priority: 'medium', due: ago(8), completed: ago(6) },
      { col: done, title: 'Choose CMS', assignee: memberships.admin, priority: 'high', due: ago(4), completed: ago(3) },
    ] as const;

    const lastPos: Record<string, string | null> = {};
    const tasks = [];
    for (const s of specs) {
      const pos = tail(lastPos[s.col.id] ?? null);
      lastPos[s.col.id] = pos;
      tasks.push(
        await tx.task.create({
          data: {
            tenantId: tenant.id,
            projectId: project.id,
            boardId: board.id,
            columnId: s.col.id,
            title: s.title,
            description: `Part of the ${project.name} project.`,
            assigneeMembershipId: s.assignee,
            reporterMembershipId: memberships.manager,
            priority: s.priority,
            dueDate: new Date(ymd(s.due)),
            position: pos,
            completedAt: 'completed' in s ? s.completed : null,
          },
        }),
      );
    }
    // Ensure between() still has room after the seeded keys.
    between(tasks[0].position, null);

    await tx.comment.createMany({
      data: [
        { tenantId: tenant.id, taskId: tasks[3].id, authorMembershipId: memberships.manager, content: 'Can we try a mega-menu variant too?' },
        { tenantId: tenant.id, taskId: tasks[3].id, authorMembershipId: memberships.member, content: `Sure @[Max Manager](mid:${memberships.manager}), drafting it now.` },
      ],
    });

    const entries = [
      { task: tasks[6], who: memberships.member, start: ago(6), secs: 3 * 3600 },
      { task: tasks[6], who: memberships.member, start: ago(5), secs: 2 * 3600 },
      { task: tasks[3], who: memberships.member, start: ago(1), secs: 90 * 60 },
      { task: tasks[5], who: memberships.manager, start: ago(12), secs: 3600 },
      { task: tasks[4], who: memberships.manager, start: ago(2), secs: 45 * 60 },
      { task: tasks[7], who: memberships.admin, start: ago(3), secs: 2 * 3600 },
    ];
    for (const e of entries) {
      await tx.timeEntry.create({
        data: {
          tenantId: tenant.id,
          userMembershipId: e.who,
          taskId: e.task.id,
          startedAt: e.start,
          stoppedAt: new Date(e.start.getTime() + e.secs * 1000),
          durationSeconds: e.secs,
          source: 'manual',
        },
      });
    }

    await tx.$executeRaw`SELECT audit_log_append(${tenant.id}::uuid, NULL, NULL, 'seed.created', 'tenant', ${tenant.id}, '{"source":"prisma/seed.ts"}'::jsonb)`;
    console.log(`Seeded demo tenant ${tenant.name} (${tenant.id}).`);
  });
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
