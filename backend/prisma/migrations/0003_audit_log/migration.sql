-- Append-only, tamper-evident audit log (Constitution Principle V, FR-008, FR-024).
--
-- 1. Converts audit_log into a table partitioned by month (created_at).
-- 2. Rows may only be inserted through audit_log_append(), which chains each
--    row's SHA-256 hash to the previous row of the same tenant.
-- 3. UPDATE/DELETE are blocked by trigger for every role, including the owner.
--
-- Retention: partitions older than 12 months may be detached and archived to
-- cold storage by operations (docs/operations/backups.md); never dropped early.

DROP TABLE IF EXISTS "audit_log";

CREATE TABLE "audit_log" (
  "id"                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id"           uuid        NOT NULL,
  "actor_user_id"       uuid,
  "actor_membership_id" uuid,
  "action"              text        NOT NULL,
  "resource_type"       text        NOT NULL,
  "resource_id"         text,
  "metadata"            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "prev_hash"           text,
  "hash"                text        NOT NULL,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id", "created_at")
) PARTITION BY RANGE ("created_at");

CREATE INDEX "audit_log_tenant_id_created_at_idx" ON "audit_log" ("tenant_id", "created_at");

CREATE TABLE "audit_log_default" PARTITION OF "audit_log" DEFAULT;

-- Creates the partition for a given month if missing. Called by audit_log_append
-- so partitions appear lazily; ops may also pre-create them.
CREATE OR REPLACE FUNCTION audit_log_ensure_partition(ts timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  start_month date := date_trunc('month', ts)::date;
  end_month   date := (date_trunc('month', ts) + interval '1 month')::date;
  part_name   text := format('audit_log_%s', to_char(start_month, 'YYYY_MM'));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = part_name) THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF audit_log FOR VALUES FROM (%L) TO (%L)',
      part_name, start_month, end_month
    );
  END IF;
EXCEPTION WHEN duplicate_table THEN
  NULL;
END $$;

-- Append with hash chain. SECURITY DEFINER so the unprivileged app role can insert
-- and partitions can be created lazily; RLS (FORCE) still applies to the owner, so the
-- row's tenant_id must match the caller's app.tenant_id setting.
CREATE OR REPLACE FUNCTION audit_log_append(
  p_tenant_id uuid,
  p_actor_user_id uuid,
  p_actor_membership_id uuid,
  p_action text,
  p_resource_type text,
  p_resource_id text,
  p_metadata jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prev_hash text;
  v_id uuid := gen_random_uuid();
  v_created timestamptz := clock_timestamp();
  v_payload text;
  v_hash text;
BEGIN
  PERFORM audit_log_ensure_partition(v_created);

  -- Serialise appends per tenant so the chain is linear.
  PERFORM pg_advisory_xact_lock(hashtext('audit_log:' || p_tenant_id::text));

  SELECT hash INTO v_prev_hash
  FROM audit_log
  WHERE tenant_id = p_tenant_id
  ORDER BY created_at DESC, id DESC
  LIMIT 1;

  v_payload := concat_ws('|',
    COALESCE(v_prev_hash, ''),
    v_id::text,
    p_tenant_id::text,
    COALESCE(p_actor_user_id::text, ''),
    COALESCE(p_actor_membership_id::text, ''),
    p_action,
    p_resource_type,
    COALESCE(p_resource_id, ''),
    COALESCE(p_metadata::text, '{}'),
    to_char(v_created AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  );
  v_hash := encode(sha256(convert_to(v_payload, 'UTF8')), 'hex');

  INSERT INTO audit_log (id, tenant_id, actor_user_id, actor_membership_id, action, resource_type, resource_id, metadata, prev_hash, hash, created_at)
  VALUES (v_id, p_tenant_id, p_actor_user_id, p_actor_membership_id, p_action, p_resource_type, p_resource_id, COALESCE(p_metadata, '{}'::jsonb), v_prev_hash, v_hash, v_created);

  RETURN v_id;
END $$;

-- Recomputes the chain for a tenant; returns one row per entry with ok=false where tampering is detected.
CREATE OR REPLACE FUNCTION audit_log_verify_chain(p_tenant_id uuid)
RETURNS TABLE (id uuid, ok boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  r record;
  v_prev text := NULL;
  v_expected text;
BEGIN
  FOR r IN
    SELECT * FROM audit_log WHERE tenant_id = p_tenant_id ORDER BY created_at ASC, audit_log.id ASC
  LOOP
    v_expected := encode(sha256(convert_to(concat_ws('|',
      COALESCE(v_prev, ''),
      r.id::text,
      r.tenant_id::text,
      COALESCE(r.actor_user_id::text, ''),
      COALESCE(r.actor_membership_id::text, ''),
      r.action,
      r.resource_type,
      COALESCE(r.resource_id, ''),
      COALESCE(r.metadata::text, '{}'),
      to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    ), 'UTF8')), 'hex');
    id := r.id;
    ok := (r.hash = v_expected AND r.prev_hash IS NOT DISTINCT FROM v_prev);
    v_prev := r.hash;
    RETURN NEXT;
  END LOOP;
END $$;

-- Append-only: block UPDATE and DELETE for everyone (including the owner).
CREATE OR REPLACE FUNCTION audit_log_block_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% not permitted)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();

-- Re-apply RLS to the recreated table (0002 ran before this migration).
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "audit_log"
  USING (rls_bypass_enabled() OR tenant_id = current_tenant_id())
  WITH CHECK (rls_bypass_enabled() OR tenant_id = current_tenant_id());
