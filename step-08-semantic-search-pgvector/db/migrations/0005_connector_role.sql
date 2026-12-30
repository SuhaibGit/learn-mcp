-- 0005: Least-privilege connector role for the Worker.
-- Created here, not in the Neon console: a role made in the console or API joins
-- neon_superuser, which has BYPASSRLS and would skip every row-level security
-- policy. This role can read and write business rows but cannot change the
-- schema. No password is stored here; set one by hand on each branch.
-- The owner role (the one that runs migrations) keeps full rights.

DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
		CREATE ROLE app_connector LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
	ELSE
		ALTER ROLE app_connector LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
	END IF;
END
$$;

-- Business schema: use it, read and write rows, never create objects or truncate.
REVOKE ALL ON SCHEMA sales FROM app_connector;
GRANT USAGE ON SCHEMA sales TO app_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA sales FROM app_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sales TO app_connector;

-- The old flat sheet is read by compare_designs only.
REVOKE ALL ON SCHEMA staging FROM app_connector;
GRANT USAGE ON SCHEMA staging TO app_connector;
REVOKE ALL ON ALL TABLES IN SCHEMA staging FROM app_connector;
GRANT SELECT ON staging.flat_sales TO app_connector;

-- Future tables added by the owner get the same row rights, nothing more.
ALTER DEFAULT PRIVILEGES IN SCHEMA sales
	GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_connector;
