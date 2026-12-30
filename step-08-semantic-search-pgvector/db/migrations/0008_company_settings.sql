-- Per-company settings (source of truth). Cached in KV under tenantKey(ctx, "settings").

CREATE TABLE IF NOT EXISTS sales.company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL DEFAULT 'USD',
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold numeric(12,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON sales.company_settings;
CREATE POLICY tenant_isolation ON sales.company_settings
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
