import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestApp, TestSession } from '../setup/test-app';

/**
 * Contract tests: every documented path+method in openapi.yaml is exercised
 * against the running app and must answer with a documented status code and
 * JSON (or problem+json) body. Request/response schema validation is performed
 * by express-openapi-validator when OPENAPI_VALIDATION=true (enabled here).
 */
describe('OpenAPI contract', () => {
  process.env.OPENAPI_VALIDATION = 'true';
  const t = new TestApp();
  let admin: TestSession;
  let spec: { paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };

  beforeAll(async () => {
    await t.start();
    admin = await t.signup('contract');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const yaml = require('js-yaml') as { load: (s: string) => unknown };
    spec = yaml.load(readFileSync(resolve(__dirname, '../../../specs/001-build-me-multi/contracts/openapi.yaml'), 'utf8')) as typeof spec;
  });
  afterAll(() => t.stop());

  it('documents every route the app exposes under /api/v1', async () => {
    const router = (t.app.getHttpAdapter().getInstance() as { _router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } })._router;
    const exposed = router.stack
      .filter((l) => l.route && l.route.path.startsWith('/api/v1/'))
      .flatMap((l) => Object.keys(l.route!.methods).map((m) => `${m.toUpperCase()} ${l.route!.path.replace('/api/v1', '').replace(/:(\w+)/g, '{$1}')}`));
    const documented = new Set(
      Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)),
    );
    const missing = exposed.filter((r) => !documented.has(r));
    expect(missing).toEqual([]);
  });

  it('auth endpoints follow the contract', async () => {
    const bad = await t.http.post('/api/v1/auth/signup').send({ email: 'nope' }).expect(400);
    expect(bad.body).toMatchObject({ status: 400, title: 'Bad Request' });
    expect(Array.isArray(bad.body.errors)).toBe(true);
    await t.http.post('/api/v1/auth/login').send({ email: admin.email, password: 'correct-horse-battery' }).expect(200);
    await t.http.get('/api/v1/auth/me').expect(401);
    const me = await t.as(admin).get('/api/v1/auth/me').expect(200);
    expect(me.body).toHaveProperty('tenant.id', admin.tenantId);
  });

  it('membership endpoints follow the contract', async () => {
    const inv = await t.as(admin).post('/api/v1/memberships/invite').send({ email: 'c@example.com', role: 'member' }).expect(201);
    expect(inv.body).toMatchObject({ role: 'member', status: 'invited' });
    const preview = await t.http.get(`/api/v1/memberships/invitation?token=${new URL(inv.body.acceptUrl).searchParams.get('token')}`).expect(200);
    expect(preview.body).toMatchObject({ email: 'c@example.com', requiresPassword: true });
    await t.as(admin).get('/api/v1/memberships').expect(200);
    await t.as(admin).patch(`/api/v1/memberships/${inv.body.id}`).send({ role: 'viewer' }).expect(200);
    await t.as(admin).delete(`/api/v1/memberships/${inv.body.id}`).expect(204);
  });

  it('project/board/column/task/comment endpoints follow the contract', async () => {
    const p = await t.createProject(admin);
    await t.as(admin).get('/api/v1/projects').expect(200);
    await t.as(admin).get(`/api/v1/projects/${p.id}`).expect(200);
    await t.as(admin).patch(`/api/v1/projects/${p.id}`).send({ name: 'Renamed' }).expect(200);
    const b = await t.as(admin).post(`/api/v1/projects/${p.id}/boards`).send({ name: 'Second' }).expect(201);
    await t.as(admin).get(`/api/v1/projects/${p.id}/boards`).expect(200);
    const col = await t.as(admin).post(`/api/v1/boards/${b.body.id}/columns`).send({ name: 'Review', position: 2 }).expect(201);
    await t.as(admin).patch(`/api/v1/columns/${col.body.id}`).send({ wipLimit: 3 }).expect(200);
    const task = await t.createTask(admin, p.id, { columnId: col.body.id });
    await t.as(admin).get(`/api/v1/projects/${p.id}/tasks`).expect(200);
    await t.as(admin).get(`/api/v1/tasks/${task.id}`).expect(200);
    await t.as(admin).post(`/api/v1/tasks/${task.id}/comments`).send({ content: 'hello' }).expect(201);
    await t.as(admin).get(`/api/v1/tasks/${task.id}/comments`).expect(200);
    await t.as(admin).delete(`/api/v1/columns/${col.body.id}`).expect(400); // has tasks, needs reassignment
    const board = await t.board(admin, b.body.id);
    await t.as(admin).delete(`/api/v1/columns/${col.body.id}?reassignToColumnId=${board.columns[0].id}`).expect(204);
    await t.as(admin).delete(`/api/v1/tasks/${task.id}`).expect(204);
    await t.as(admin).delete(`/api/v1/projects/${p.id}`).expect(204);
    await t.as(admin).get(`/api/v1/projects/${p.id}`).expect(404);
  });

  it('time tracking and report endpoints follow the contract', async () => {
    const p = await t.createProject(admin);
    const task = await t.createTask(admin, p.id);
    await t.as(admin).post(`/api/v1/tasks/${task.id}/timer/start`).expect(201);
    await t.as(admin).get('/api/v1/timer/active').expect(200);
    await t.as(admin).post('/api/v1/timer/stop').expect(200);
    await t.as(admin).post('/api/v1/timer/stop').expect(404);
    const e = await t.as(admin).post('/api/v1/time-entries').send({ taskId: task.id, date: '2026-01-01', durationSeconds: 60 }).expect(201);
    await t.as(admin).get('/api/v1/time-entries').expect(200);
    await t.as(admin).patch(`/api/v1/time-entries/${e.body.id}`).send({ notes: 'n' }).expect(200);
    await t.as(admin).delete(`/api/v1/time-entries/${e.body.id}`).expect(204);
    for (const r of ['summary', 'tasks-completed', 'hours-logged', 'overdue-tasks', 'project-progress']) {
      await t.as(admin).get(`/api/v1/reports/${r}`).expect(200);
    }
    await t.as(admin).get('/api/v1/reports/summary?from=not-a-date').expect(400);
    await t.as(admin).get('/api/v1/reports/exports').expect(200);
    await t.as(admin).get('/api/v1/notifications').expect(200);
    await t.as(admin).get('/api/v1/notifications/unread-count').expect(200);
    await t.as(admin).post('/api/v1/notifications/read-all').expect(201);
    await t.as(admin).get('/api/v1/users/me/preferences').expect(200);
    await t.as(admin).patch('/api/v1/users/me/preferences').send({ email: false }).expect(200);
    await t.as(admin).get('/api/v1/tenant').expect(200);
    await t.as(admin).get('/api/v1/tenant/audit-log').expect(200);
    await t.http.get('/health').expect(200);
  });
});
