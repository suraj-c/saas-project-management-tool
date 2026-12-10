import { TestApp, TestSession } from '../setup/test-app';

describe('US4 — reporting dashboard', () => {
  const t = new TestApp();
  let admin: TestSession;
  let manager: TestSession;
  let member: TestSession;
  let viewer: TestSession;
  let other: TestSession;
  let projectId: string;

  beforeAll(async () => {
    await t.start();
    admin = await t.signup('us4');
    manager = await t.invite(admin, 'manager');
    member = await t.invite(admin, 'member');
    viewer = await t.invite(admin, 'viewer');
    other = await t.signup('us4-other');
    const p = await t.createProject(manager, 'Report project');
    projectId = p.id;
    const board = await t.board(manager, p.boards[0].id);
    const done = board.columns.find((c) => c.isDone)!;

    const t1 = await t.createTask(manager, projectId, { title: 'done by member', assigneeMembershipId: member.membershipId });
    await t.as(manager).patch(`/api/v1/tasks/${t1.id}`).send({ columnId: done.id }).expect(200);
    const t2 = await t.createTask(manager, projectId, { title: 'done by manager', assigneeMembershipId: manager.membershipId });
    await t.as(manager).patch(`/api/v1/tasks/${t2.id}`).send({ columnId: done.id }).expect(200);
    await t.createTask(manager, projectId, { title: 'overdue', dueDate: '2020-01-01', assigneeMembershipId: member.membershipId });
    await t.as(member).post('/api/v1/time-entries').send({ taskId: t1.id, date: '2026-03-01', durationSeconds: 7200 }).expect(201);
    await t.as(manager).post('/api/v1/time-entries').send({ taskId: t2.id, date: '2026-03-01', durationSeconds: 3600 }).expect(201);

    // Data in another tenant that must never leak into this tenant's reports.
    const op = await t.createProject(other, 'Other');
    const ot = await t.createTask(other, op.id, { title: 'other overdue', dueDate: '2020-01-01' });
    await t.as(other).post('/api/v1/time-entries').send({ taskId: ot.id, date: '2026-03-01', durationSeconds: 36000 }).expect(201);
  });
  afterAll(() => t.stop());

  it('admin summary is scoped to the tenant', async () => {
    const res = await t.as(admin).get('/api/v1/reports/summary').expect(200);
    expect(res.body).toMatchObject({ scope: 'workspace', tasksCompleted: 2, hoursLogged: 3, activeProjects: 1, overdueTasks: 1 });
  });

  it('filters by project, member and date range', async () => {
    const byMember = await t.as(manager).get(`/api/v1/reports/summary?membershipId=${member.membershipId}`).expect(200);
    expect(byMember.body).toMatchObject({ tasksCompleted: 1, hoursLogged: 2, overdueTasks: 1 });
    const byDate = await t.as(manager).get('/api/v1/reports/hours-logged?from=2026-04-01&to=2026-05-01').expect(200);
    expect(byDate.body.byMember).toHaveLength(0);
    const hours = await t.as(manager).get(`/api/v1/reports/hours-logged?projectId=${projectId}`).expect(200);
    expect(hours.body.byProject[0]).toMatchObject({ projectId, hours: 3 });
    const completed = await t.as(manager).get('/api/v1/reports/tasks-completed').expect(200);
    expect(completed.body.series.reduce((a: number, r: { count: number }) => a + r.count, 0)).toBe(2);
  });

  it('member gets personal metrics only, even when asking for someone else', async () => {
    const res = await t.as(member).get(`/api/v1/reports/summary?membershipId=${manager.membershipId}`).expect(200);
    expect(res.body).toMatchObject({ scope: 'personal', tasksCompleted: 1, hoursLogged: 2 });
    const hours = await t.as(member).get('/api/v1/reports/hours-logged').expect(200);
    expect(hours.body.byMember.map((m: { membershipId: string }) => m.membershipId)).toEqual([member.membershipId]);
  });

  it('viewer is denied', async () => {
    await t.as(viewer).get('/api/v1/reports/summary').expect(403);
  });

  it('exports are enqueued, audited and scoped', async () => {
    const res = await t.as(manager).post('/api/v1/reports/exports').send({ type: 'time-entries', projectId }).expect(201);
    expect(res.body.status).toBe('pending');
    const status = await t.as(manager).get(`/api/v1/reports/exports/${res.body.id}`).expect(200);
    expect(['pending', 'running', 'completed', 'failed']).toContain(status.body.status);
    await t.as(other).get(`/api/v1/reports/exports/${res.body.id}`).expect(404);
    await t.as(member).get(`/api/v1/reports/exports/${res.body.id}`).expect(403);
    const audit = await t.as(admin).get('/api/v1/tenant/audit-log?limit=50').expect(200);
    expect(audit.body.some((a: { action: string; resource_id: string }) => a.action === 'export.requested' && a.resource_id === res.body.id)).toBe(true);
  });
});
