import { TestApp, TestSession } from '../setup/test-app';

describe('US1 — tenant sign-up, onboarding, isolation, RBAC, audit', () => {
  const t = new TestApp();
  let adminA: TestSession;
  let adminB: TestSession;

  beforeAll(async () => {
    await t.start();
    adminA = await t.signup('us1-a');
    adminB = await t.signup('us1-b');
  });
  afterAll(() => t.stop());

  it('sign-up creates a tenant and an admin membership', async () => {
    const me = await t.as(adminA).get('/api/v1/auth/me').expect(200);
    expect(me.body.membership.role).toBe('admin');
    expect(me.body.tenant.id).toBe(adminA.tenantId);
  });

  it('invite → accept → member sees only their workspace', async () => {
    const member = await t.invite(adminA, 'member');
    const list = await t.as(member).get('/api/v1/memberships').expect(200);
    expect(list.body.every((m: { tenantId: string }) => m.tenantId === adminA.tenantId)).toBe(true);
    expect(list.body.map((m: { id: string }) => m.id)).toContain(member.membershipId);
  });

  it('tenant isolation: Tenant A cannot read or modify Tenant B memberships', async () => {
    const bMembers = await t.as(adminB).get('/api/v1/memberships').expect(200);
    const bMembershipId = bMembers.body[0].id;
    await t.as(adminA).patch(`/api/v1/memberships/${bMembershipId}`).send({ role: 'viewer' }).expect(404);
    await t.as(adminA).delete(`/api/v1/memberships/${bMembershipId}`).expect(404);
    const aMembers = await t.as(adminA).get('/api/v1/memberships').expect(200);
    expect(aMembers.body.map((m: { id: string }) => m.id)).not.toContain(bMembershipId);
  });

  it('RBAC: non-admins cannot invite, change roles or remove', async () => {
    const manager = await t.invite(adminA, 'manager');
    const viewer = await t.invite(adminA, 'viewer');
    await t.as(manager).post('/api/v1/memberships/invite').send({ email: 'x@example.com', role: 'member' }).expect(403);
    await t.as(viewer).patch(`/api/v1/memberships/${manager.membershipId}`).send({ role: 'admin' }).expect(403);
    await t.as(manager).delete(`/api/v1/memberships/${viewer.membershipId}`).expect(403);
  });

  it('role change takes effect on the next request and is audited', async () => {
    const member = await t.invite(adminA, 'member');
    await t.as(member).post('/api/v1/projects').send({ name: 'nope' }).expect(403);
    await t.as(adminA).patch(`/api/v1/memberships/${member.membershipId}`).send({ role: 'manager' }).expect(200);
    await t.as(member).post('/api/v1/projects').send({ name: 'now allowed' }).expect(201);

    const audit = await t.as(adminA).get('/api/v1/tenant/audit-log?limit=50').expect(200);
    const entry = audit.body.find((e: { action: string; resource_id: string }) => e.action === 'member.role_changed' && e.resource_id === member.membershipId);
    expect(entry).toBeDefined();
    expect(entry.metadata).toMatchObject({ from: 'member', to: 'manager' });
  });

  it('removal invalidates the session immediately and is audited', async () => {
    const member = await t.invite(adminA, 'member');
    await t.as(adminA).delete(`/api/v1/memberships/${member.membershipId}`).expect(204);
    await t.as(member).get('/api/v1/auth/me').expect(401);
    await t.http.post('/api/v1/auth/refresh').send({ refreshToken: member.refreshToken }).expect(401);
    const audit = await t.as(adminA).get('/api/v1/tenant/audit-log?limit=50').expect(200);
    expect(audit.body.some((e: { action: string; resource_id: string }) => e.action === 'member.removed' && e.resource_id === member.membershipId)).toBe(true);
  });

  it('same email can belong to multiple tenants and must choose at login', async () => {
    const shared = await t.invite(adminA, 'member', 'shared');
    // Invite the same email into tenant B
    const inv = await t.as(adminB).post('/api/v1/memberships/invite').send({ email: shared.email, role: 'viewer' }).expect(201);
    const token = new URL(inv.body.acceptUrl).searchParams.get('token')!;
    await t.http.post('/api/v1/memberships/accept').send({ token }).expect(200);

    const login = await t.http.post('/api/v1/auth/login').send({ email: shared.email, password: 'correct-horse-battery' }).expect(200);
    expect(login.body.status).toBe('select_tenant');
    expect(login.body.tenants.map((x: { id: string }) => x.id).sort()).toEqual([adminA.tenantId, adminB.tenantId].sort());

    const chosen = await t.http.post('/api/v1/auth/login').send({ email: shared.email, password: 'correct-horse-battery', tenantId: adminB.tenantId }).expect(200);
    expect(chosen.body.status).toBe('authenticated');
    expect(chosen.body.tenant.role).toBe('viewer');
  });

  it('login rejects bad credentials with problem+json', async () => {
    const res = await t.http.post('/api/v1/auth/login').send({ email: adminA.email, password: 'wrong-password-123' }).expect(401);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 401, title: 'Unauthorized' });
  });

  it('refresh rotates tokens', async () => {
    const r1 = await t.http.post('/api/v1/auth/refresh').send({ refreshToken: adminB.refreshToken }).expect(200);
    await t.http.post('/api/v1/auth/refresh').send({ refreshToken: adminB.refreshToken }).expect(401);
    adminB = { ...adminB, accessToken: r1.body.tokens.accessToken, refreshToken: r1.body.tokens.refreshToken };
    await t.as(adminB).get('/api/v1/auth/me').expect(200);
  });
});
