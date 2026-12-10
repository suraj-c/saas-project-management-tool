-- Runs once when the docker-compose Postgres volume is initialised.
-- The API must connect as a role WITHOUT superuser/BYPASSRLS so that
-- Row-Level Security is actually enforced. Migrations run as the owner (pmtool).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pmtool_app') THEN
    CREATE ROLE pmtool_app LOGIN PASSWORD 'pmtool_app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT CONNECT ON DATABASE pmtool TO pmtool_app;

CREATE DATABASE pmtool_test;
GRANT CONNECT ON DATABASE pmtool_test TO pmtool_app;
