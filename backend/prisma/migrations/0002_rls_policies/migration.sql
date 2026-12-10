-- Row-Level Security for every tenant-scoped table.
--
-- The application sets `app.tenant_id` (via set_config(..., true) = transaction-local)
-- at the start of every tenant transaction. Rows whose tenant_id differs are
-- invisible and un-writable, even if application code forgets a WHERE clause.
--
-- `app.bypass_rls = 'on'` is honoured ONLY for the authentication flows that must
-- look up memberships across tenants (sign-up, login, invitation acceptance).
-- Those call sites are confined to TenantAwarePrismaService.bypassRls().
--
-- FORCE ROW LEVEL SECURITY makes the policies apply to the table owner too
-- (Prisma typically connects as the owner), so there is no privileged bypass
-- short of a superuser.

CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION rls_bypass_enabled() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.bypass_rls', true), '') = 'on'
$$;

-- Grant the application role (non-superuser, NOBYPASSRLS) access to the schema.
-- The role is created outside migrations (infra/postgres/*.sql or by operations).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pmtool_app') THEN
    GRANT USAGE ON SCHEMA public TO pmtool_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pmtool_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pmtool_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pmtool_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO pmtool_app;
  END IF;
END $$;

-- tenants: a tenant may only see its own row.
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "tenants";
CREATE POLICY tenant_isolation ON "tenants"
  USING (rls_bypass_enabled() OR id = current_tenant_id())
  WITH CHECK (rls_bypass_enabled() OR id = current_tenant_id());

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'memberships', 'projects', 'boards', 'columns', 'tasks', 'comments',
    'activities', 'notifications', 'time_entries', 'exports', 'audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (rls_bypass_enabled() OR tenant_id = current_tenant_id()) WITH CHECK (rls_bypass_enabled() OR tenant_id = current_tenant_id())',
      t
    );
  END LOOP;
END $$;

-- One running timer per member (R14): enforced at the database level.
CREATE UNIQUE INDEX IF NOT EXISTS "time_entries_one_running_per_member"
  ON "time_entries" ("user_membership_id") WHERE "stopped_at" IS NULL;

-- Defensive check: tenant_id on child rows must match the parent's tenant.
CREATE OR REPLACE FUNCTION assert_same_tenant() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_tenant uuid;
BEGIN
  IF TG_TABLE_NAME = 'boards' THEN
    SELECT tenant_id INTO parent_tenant FROM projects WHERE id = NEW.project_id;
  ELSIF TG_TABLE_NAME = 'columns' THEN
    SELECT tenant_id INTO parent_tenant FROM boards WHERE id = NEW.board_id;
  ELSIF TG_TABLE_NAME = 'tasks' THEN
    SELECT tenant_id INTO parent_tenant FROM projects WHERE id = NEW.project_id;
  ELSIF TG_TABLE_NAME IN ('comments', 'activities', 'time_entries') THEN
    SELECT tenant_id INTO parent_tenant FROM tasks WHERE id = NEW.task_id;
  END IF;
  IF parent_tenant IS NOT NULL AND parent_tenant <> NEW.tenant_id THEN
    RAISE EXCEPTION 'tenant mismatch on %: % vs parent %', TG_TABLE_NAME, NEW.tenant_id, parent_tenant
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['boards', 'columns', 'tasks', 'comments', 'activities', 'time_entries'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_same_tenant ON %I', t, t);
    EXECUTE format('CREATE TRIGGER %I_same_tenant BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION assert_same_tenant()', t, t);
  END LOOP;
END $$;
