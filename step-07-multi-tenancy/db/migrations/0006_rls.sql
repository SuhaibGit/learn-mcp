-- 0006: Row-level security on every business table.
-- One policy for ALL roles (not only the connector role):
--   USING      hides rows that belong to another company from reads, updates
--              and deletes;
--   WITH CHECK refuses writing a row whose org_id is another company's.
-- current_setting('app.tenant_id', true) returns NULL when no company was set,
-- and org_id = NULL is NULL, so a query or write with no company fails closed.
-- ENABLE turns the policies on; FORCE makes them apply to the table owner too,
-- so the owner's seed and migration scripts must set the company as well.

ALTER TABLE sales.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.customers FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.categories FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.products FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.orders FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.order_items FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The staging sheet holds the same companies' raw rows, so protect it too.
ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security does not apply to TRUNCATE, so remove the privilege from
-- both the connector role and the owner (the role that runs migrations).
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM CURRENT_USER;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM CURRENT_USER;
