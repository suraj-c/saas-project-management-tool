import { TestApp } from '../setup/test-app';
import { TenantAwarePrismaService } from '../../src/common/prisma/tenant-aware-prisma.service';

/**
 * Proves Row-Level Security holds even when application filters are bypassed:
 * a tenant-scoped client for Tenant A must not see Tenant B's rows, and
 * queries with no tenant context see nothing at all.
 */
describe('RLS enforcement', () => {
  const t = new TestApp();
  let db: TenantAwarePrismaService;
  let a: Awaited<ReturnType<TestApp['signup']>>;
  let b: Awaited<ReturnType<TestApp['signup']>>;

  beforeAll(async () => {
    await t.start();
    db = t.app.get(TenantAwarePrismaService);
    a = await t.signup('rls-a');
    b = await t.signup('rls-b');
    await t.createProject(a, 'A project');
    await t.createProject(b, 'B project');
  });
  afterAll(() => t.stop());

  it('tenant-scoped client only returns its own rows with no WHERE clause', async () => {
    const aProjects = await db.forTenant(a.tenantId).project.findMany();
    expect(aProjects.every((p) => p.tenantId === a.tenantId)).toBe(true);
    expect(aProjects.some((p) => p.name === 'B project')).toBe(false);

    const bMembers = await db.forTenant(b.tenantId).membership.findMany();
    expect(bMembers.map((m) => m.tenantId)).toEqual([b.tenantId]);
  });

  it('explicitly querying another tenant id by primary key returns nothing', async () => {
    const bProject = (await db.forTenant(b.tenantId).project.findMany())[0];
    const leaked = await db.forTenant(a.tenantId).project.findUnique({ where: { id: bProject.id } });
    expect(leaked).toBeNull();
  });

  it('raw client without tenant context sees zero tenant rows', async () => {
    const rows = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM projects`;
    expect(Number(rows[0].n)).toBe(0);
    const tenants = await t.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM tenants`;
    expect(Number(tenants[0].n)).toBe(0);
  });

  it('writes with a foreign tenant_id are rejected by the policy', async () => {
    await expect(
      db.forTenant(a.tenantId).project.create({
        data: { tenantId: b.tenantId, name: 'smuggled', ownerMembershipId: a.membershipId },
      }),
    ).rejects.toThrow();
  });

  it('audit log is append-only', async () => {
    await expect(
      db.transaction(a.tenantId, (tx) => tx.$executeRaw`DELETE FROM audit_log WHERE tenant_id = ${a.tenantId}::uuid`),
    ).rejects.toThrow(/append-only/);
  });
});
