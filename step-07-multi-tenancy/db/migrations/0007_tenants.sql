-- Tenant routing table (shared DB). Stores which isolation tier each company uses.
-- Dedicated enterprise tenants may have their own Neon database; the binding name
-- tells the worker which Hyperdrive config to use.

CREATE TABLE IF NOT EXISTS sales.tenants (
  org_id text PRIMARY KEY,
  tier text NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  db_binding text NOT NULL DEFAULT 'HYPERDRIVE',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sales.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.tenants FORCE ROW LEVEL SECURITY;

-- Tenants can read only their own routing row (used for diagnostics).
DROP POLICY IF EXISTS tenant_isolation ON sales.tenants;
CREATE POLICY tenant_isolation ON sales.tenants
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Seed: default shared tenants can be inserted as needed.
-- Example dedicated tenant (bind to enterprise Hyperdrive config):
-- INSERT INTO sales.tenants (org_id, tier, db_binding)
-- VALUES ('org_enterprise_example', 'dedicated', 'HYPERDRIVE_ENTERPRISE')
-- ON CONFLICT (org_id) DO NOTHING;
