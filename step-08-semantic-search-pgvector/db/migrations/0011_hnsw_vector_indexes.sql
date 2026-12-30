-- 0011: Approximate nearest-neighbour indexes for the vector columns.
-- HNSW is fast for search but approximate, so it can miss a close neighbour.
-- With only a few dozen rows Postgres still chooses a sequential scan; these
-- indexes start to matter when a tenant's tables grow to thousands of rows.
-- The indexes are global across tenants, while RLS still filters every query.
CREATE INDEX policy_passages_embedding_hnsw
	ON sales.policy_passages
	USING hnsw (embedding vector_cosine_ops);

CREATE INDEX products_description_embedding_hnsw
	ON sales.products
	USING hnsw (description_embedding vector_cosine_ops);
