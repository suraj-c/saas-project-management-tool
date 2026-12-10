import { TestApp, TestSession } from '../setup/test-app';

describe('US3 — time tracking', () => {
  const t = new TestApp();
  let admin: TestSession;
  let manager: TestSession;
  let otherManager: TestSession;
  let member: TestSession;
  let viewer: TestSession;
  let other: TestSession;
  let projectId: string;
  let taskId: string;
  let taskId2: string;

  beforeAll(async () => {
    await t.start();
    admin = await t.signup('us3');
    manager = await t.invite(admin, 'manager');
    otherManager = await t.invite(admin, 'manager', 'other-manager');
    member = await t.invite(admin, 'member');
    viewer = await t.invite(admin, 'viewer');
    other = await t.signup('us3-other');
    const p = await t.createProject(manager, 'Time project');
    projectId = p.id;
    taskId = (await t.createTask(manager, projectId, { title: 'a', assigneeMembershipId: member.membershipId })).id;
    taskId2 = (await t.createTask(manager, projectId, { title: 'b' })).id;
  });
  afterAll(() => t.stop());

  it('start/stop timer records an entry', async () => {
    const started = await t.as(member).post(`/api/v1/tasks/${taskId}/timer/start`).expect(201);
    expect(started.body.entry.stoppedAt).toBeNull();
    const active = await t.as(member).get('/api/v1/timer/active').expect(200);
    expect(active.body.id).toBe(started.body.entry.id);
    const stopped = await t.as(member).post(`/api/v1/tasks/${taskId}/timer/stop`).expect(200);
    expect(stopped.body.durationSeconds).toBeGreaterThanOrEqual(0);
    expect(stopped.body.source).toBe('timer');
  });

  it('starting a second timer auto-stops the first', async () => {
    const first = await t.as(member).post(`/api/v1/tasks/${taskId}/timer/start`).expect(201);
    const second = await t.as(member).post(`/api/v1/tasks/${taskId2}/timer/start`).expect(201);
    expect(second.body.autoStopped.id).toBe(first.body.entry.id);
    const active = await t.as(member).get('/api/v1/timer/active').expect(200);
    expect(active.body.taskId).toBe(taskId2);
    await t.as(member).post('/api/v1/timer/stop').expect(200);
  });

  it('manual entries are saved and tied to the task', async () => {
    const res = await t.as(member).post('/api/v1/time-entries').send({ taskId, date: '2026-02-01', durationSeconds: 3600, notes: 'offline' }).expect(201);
    expect(res.body.source).toBe('manual');
    expect(res.body.task.id).toBe(taskId);
  });

  it('viewer cannot create entries', async () => {
    await t.as(viewer).post('/api/v1/time-entries').send({ taskId, date: '2026-02-01', durationSeconds: 60 }).expect(403);
    await t.as(viewer).post(`/api/v1/tasks/${taskId}/timer/start`).expect(403);
  });

  it('manager sees and edits project entries; non-owning manager and other members cannot', async () => {
    const entry = (await t.as(member).post('/api/v1/time-entries').send({ taskId, date: '2026-02-02', durationSeconds: 600 }).expect(201)).body;
    const list = await t.as(manager).get(`/api/v1/time-entries?projectId=${projectId}`).expect(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).toContain(entry.id);
    await t.as(manager).patch(`/api/v1/time-entries/${entry.id}`).send({ durationSeconds: 900 }).expect(200);
    await t.as(otherManager).patch(`/api/v1/time-entries/${entry.id}`).send({ durationSeconds: 1 }).expect(403);
    const otherList = await t.as(otherManager).get(`/api/v1/time-entries?projectId=${projectId}`).expect(200);
    expect(otherList.body.items.map((e: { id: string }) => e.id)).not.toContain(entry.id);
    const audit = await t.as(admin).get('/api/v1/tenant/audit-log?limit=50').expect(200);
    expect(audit.body.some((a: { action: string; resource_id: string }) => a.action === 'time_entry.updated_by_manager' && a.resource_id === entry.id)).toBe(true);
    await t.as(admin).delete(`/api/v1/time-entries/${entry.id}`).expect(204);
  });

  it('tenant isolation on time entries', async () => {
    const entry = (await t.as(member).post('/api/v1/time-entries').send({ taskId, date: '2026-02-03', durationSeconds: 60 }).expect(201)).body;
    await t.as(other).patch(`/api/v1/time-entries/${entry.id}`).send({ durationSeconds: 1 }).expect(404);
    await t.as(other).post('/api/v1/time-entries').send({ taskId, date: '2026-02-03', durationSeconds: 60 }).expect(404);
    const list = await t.as(other).get('/api/v1/time-entries').expect(200);
    expect(list.body.items).toHaveLength(0);
  });

  it('removing a member stops their running timer and preserves the entry', async () => {
    const temp = await t.invite(admin, 'member', 'temp');
    const started = await t.as(temp).post(`/api/v1/tasks/${taskId2}/timer/start`).expect(201);
    await t.as(admin).delete(`/api/v1/memberships/${temp.membershipId}`).expect(204);
    const list = await t.as(admin).get(`/api/v1/time-entries?membershipId=${temp.membershipId}`).expect(200);
    const entry = list.body.items.find((e: { id: string }) => e.id === started.body.entry.id);
    expect(entry.stoppedAt).toBeTruthy();
    expect(entry.notes).toMatch(/Auto-stopped/);
  });
});
