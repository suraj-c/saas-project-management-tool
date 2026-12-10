import { io, Socket } from 'socket.io-client';
import { TestApp, TestSession } from '../setup/test-app';

describe('US2 — projects, boards, tasks, comments, realtime', () => {
  const t = new TestApp();
  let admin: TestSession;
  let manager: TestSession;
  let member: TestSession;
  let viewer: TestSession;
  let other: TestSession;
  let projectId: string;
  let boardId: string;

  beforeAll(async () => {
    await t.start();
    admin = await t.signup('us2');
    manager = await t.invite(admin, 'manager');
    member = await t.invite(admin, 'member');
    viewer = await t.invite(admin, 'viewer');
    other = await t.signup('us2-other');
    const p = await t.createProject(manager, 'Board project');
    projectId = p.id;
    boardId = p.boards[0].id;
  });
  afterAll(() => t.stop());

  it('project creation seeds a board with default columns', async () => {
    const board = await t.board(member, boardId);
    expect(board.columns.map((c) => c.name)).toEqual(['To Do', 'In Progress', 'Done']);
    expect(board.columns[2].isDone).toBe(true);
  });

  it('tasks are ordered by LexoRank and move between columns', async () => {
    const t1 = await t.createTask(member, projectId, { title: 'one' });
    const t2 = await t.createTask(member, projectId, { title: 'two' });
    expect(t1.position < t2.position).toBe(true);

    const board = await t.board(member, boardId);
    const inProgress = board.columns[1];
    const moved = await t.as(member).patch(`/api/v1/tasks/${t2.id}`).send({ columnId: inProgress.id, afterTaskId: null }).expect(200);
    expect(moved.body.columnId).toBe(inProgress.id);

    // Reorder: put t2 back after t1 in To Do
    await t.as(member).patch(`/api/v1/tasks/${t2.id}`).send({ columnId: board.columns[0].id, afterTaskId: t1.id }).expect(200);
    const after = await t.board(member, boardId);
    expect(after.columns[0].tasks.map((x) => x.id)).toEqual([t1.id, t2.id]);

    // Moving into Done stamps completedAt
    const done = await t.as(member).patch(`/api/v1/tasks/${t1.id}`).send({ columnId: board.columns[2].id }).expect(200);
    expect(done.body.completedAt).toBeTruthy();
  });

  it('viewer can read but not mutate', async () => {
    await t.board(viewer, boardId);
    await t.as(viewer).post(`/api/v1/projects/${projectId}/tasks`).send({ title: 'x' }).expect(403);
    const task = await t.createTask(member, projectId);
    await t.as(viewer).patch(`/api/v1/tasks/${task.id}`).send({ title: 'y' }).expect(403);
    await t.as(viewer).delete(`/api/v1/tasks/${task.id}`).expect(403);
    await t.as(viewer).post(`/api/v1/tasks/${task.id}/comments`).send({ content: 'hi' }).expect(403);
  });

  it('member cannot edit or delete tasks they neither created nor own', async () => {
    const managersTask = await t.createTask(manager, projectId, { title: 'managers' });
    await t.as(member).patch(`/api/v1/tasks/${managersTask.id}`).send({ title: 'hijack' }).expect(403);
    await t.as(member).delete(`/api/v1/tasks/${managersTask.id}`).expect(403);
    // once assigned, the member may edit but still not delete
    await t.as(manager).patch(`/api/v1/tasks/${managersTask.id}`).send({ assigneeMembershipId: member.membershipId }).expect(200);
    await t.as(member).patch(`/api/v1/tasks/${managersTask.id}`).send({ title: 'mine now' }).expect(200);
    await t.as(member).delete(`/api/v1/tasks/${managersTask.id}`).expect(403);
  });

  it('tenant isolation: another tenant cannot see or touch this project', async () => {
    await t.as(other).get(`/api/v1/projects/${projectId}`).expect(404);
    await t.as(other).get(`/api/v1/boards/${boardId}`).expect(404);
    await t.as(other).post(`/api/v1/projects/${projectId}/tasks`).send({ title: 'x' }).expect(404);
    const task = await t.createTask(member, projectId);
    await t.as(other).patch(`/api/v1/tasks/${task.id}`).send({ title: 'x' }).expect(404);
    const list = await t.as(other).get('/api/v1/projects').expect(200);
    expect(list.body.map((p: { id: string }) => p.id)).not.toContain(projectId);
  });

  it('assignment and comments create notifications; mentions notify the mentioned member', async () => {
    const task = await t.createTask(manager, projectId, { title: 'notify', assigneeMembershipId: member.membershipId });
    const n1 = await t.as(member).get('/api/v1/notifications?unreadOnly=true').expect(200);
    expect(n1.body.some((n: { eventType: string; payload: { taskId: string } }) => n.eventType === 'task.assigned' && n.payload.taskId === task.id)).toBe(true);

    await t.as(manager).post(`/api/v1/tasks/${task.id}/comments`).send({ content: `ping @[Viewer](mid:${viewer.membershipId})` }).expect(201);
    const n2 = await t.as(viewer).get('/api/v1/notifications').expect(200);
    expect(n2.body.some((n: { eventType: string }) => n.eventType === 'comment.mentioned')).toBe(true);
    const n3 = await t.as(member).get('/api/v1/notifications').expect(200);
    expect(n3.body.some((n: { eventType: string; payload: { taskId: string } }) => n.eventType === 'comment.created' && n.payload.taskId === task.id)).toBe(true);
  });

  it('soft-deleting a task preserves its time entries', async () => {
    const task = await t.createTask(member, projectId, { title: 'with time' });
    await t.as(member).post('/api/v1/time-entries').send({ taskId: task.id, date: '2026-01-05', durationSeconds: 1800 }).expect(201);
    await t.as(member).delete(`/api/v1/tasks/${task.id}`).expect(204);
    const entries = await t.as(member).get(`/api/v1/time-entries?taskId=${task.id}`).expect(200);
    expect(entries.body.items).toHaveLength(1);
    expect(entries.body.items[0].task.deletedAt).toBeTruthy();
  });

  it('concurrent moves: last write wins and both are in the activity log', async () => {
    const task = await t.createTask(member, projectId, { title: 'race' });
    const board = await t.board(member, boardId);
    await Promise.all([
      t.as(member).patch(`/api/v1/tasks/${task.id}`).send({ columnId: board.columns[1].id }),
      t.as(manager).patch(`/api/v1/tasks/${task.id}`).send({ columnId: board.columns[2].id }),
    ]);
    const detail = await t.as(member).get(`/api/v1/tasks/${task.id}`).expect(200);
    expect([board.columns[1].id, board.columns[2].id]).toContain(detail.body.columnId);
    const moves = detail.body.activities.filter((a: { action: string }) => a.action === 'task.moved');
    expect(moves.length).toBeGreaterThanOrEqual(2);
  });

  it('realtime: project room receives task.moved within 5s', async () => {
    const url = await t.app.getUrl();
    const socket: Socket = io(`${url}/realtime`, { auth: { token: viewer.accessToken }, transports: ['websocket'] });
    await new Promise<void>((resolve, reject) => {
      socket.on('connected', () => resolve());
      socket.on('connect_error', reject);
    });
    const joined = await socket.emitWithAck('project:join', { projectId });
    expect(joined.ok).toBe(true);

    const task = await t.createTask(member, projectId, { title: 'rt' });
    const board = await t.board(member, boardId);
    const received = new Promise<{ task: { id: string } }>((resolve) => socket.on('task.moved', resolve));
    const started = Date.now();
    await t.as(member).patch(`/api/v1/tasks/${task.id}`).send({ columnId: board.columns[1].id }).expect(200);
    const evt = await received;
    expect(evt.task.id).toBe(task.id);
    expect(Date.now() - started).toBeLessThan(5000);

    // Foreign tenant cannot join the room
    const foreign: Socket = io(`${url}/realtime`, { auth: { token: other.accessToken }, transports: ['websocket'] });
    await new Promise<void>((resolve) => foreign.on('connected', () => resolve()));
    const denied = await foreign.emitWithAck('project:join', { projectId });
    expect(denied.ok).toBe(false);
    socket.close();
    foreign.close();
  });
});
