-- 0010: Search by meaning with pgvector.
-- Enables the vector extension, adds policy documents and their rule passages,
-- and adds product descriptions with embedding columns. Every table keeps the
-- company in its key and has forced row-level security, exactly like 0006.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE sales.policy_documents (
	org_id text NOT NULL,
	document_id text NOT NULL,
	title text NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, document_id)
);

CREATE TABLE sales.policy_passages (
	org_id text NOT NULL,
	document_id text NOT NULL,
	line integer NOT NULL CHECK (line > 0),
	content text NOT NULL,
	embedding vector(1024) NOT NULL,
	PRIMARY KEY (org_id, document_id, line),
	FOREIGN KEY (org_id, document_id)
		REFERENCES sales.policy_documents (org_id, document_id)
		ON DELETE CASCADE
);

ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.policy_documents FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales.policy_passages FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON sales.policy_documents, sales.policy_passages TO app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM app_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM CURRENT_USER;

-- Product descriptions: one plain sentence per sample product. Existing rows
-- already have forced RLS, so the owner must briefly bypass FORCE to fill them.
ALTER TABLE sales.products
	ADD COLUMN IF NOT EXISTS description text,
	ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

ALTER TABLE sales.products NO FORCE ROW LEVEL SECURITY;
UPDATE sales.products
SET description = CASE name
	WHEN 'Packing Tape' THEN 'Strong brown adhesive tape for sealing cardboard shipping boxes.'
	WHEN 'Shipping Labels' THEN 'Self-adhesive printable labels for addressing parcels and packages.'
	WHEN 'Nitrile Gloves' THEN 'Disposable powder-free protective gloves for handling chemicals and food.'
	WHEN 'Moving Box (Large)' THEN 'Heavy-duty corrugated cardboard box for packing and moving bulky items.'
	WHEN 'Safety Glasses' THEN 'Clear impact-resistant protective eyewear for workshop and warehouse work.'
	WHEN 'Desk Wipes' THEN 'Pre-moistened cleaning wipes for wiping down desks and office surfaces.'
	WHEN 'Industrial Degreaser' THEN 'Concentrated cleaning liquid that removes grease and oil from equipment and floors.'
	WHEN 'Bubble Wrap Roll' THEN 'Roll of air-cushioned plastic wrap for protecting fragile items in transit.'
	WHEN 'Safety Gloves (M)' THEN 'Medium-size protective work gloves for warehouse and handling tasks.'
	ELSE description
END
WHERE name IN (
	'Packing Tape', 'Shipping Labels', 'Nitrile Gloves', 'Moving Box (Large)',
	'Safety Glasses', 'Desk Wipes', 'Industrial Degreaser', 'Bubble Wrap Roll',
	'Safety Gloves (M)'
);
ALTER TABLE sales.products FORCE ROW LEVEL SECURITY;
