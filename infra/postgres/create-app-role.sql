-- Idempotent creation of the non-privileged application role.
-- Used by CI / test setup against databases not created by docker-compose.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pmtool_app') THEN
    CREATE ROLE pmtool_app LOGIN PASSWORD 'pmtool_app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
