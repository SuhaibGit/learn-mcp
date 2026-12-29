import pg from "pg";

export type DatabaseEnv = {
	DATABASE_URL: string;
};

// Opens one Postgres client for the request and always closes it.
// The error listener logs a dropped connection instead of letting Node treat
// the client's 'error' event as an unhandled exception that crashes the request.
export async function withDb<T>(
	env: DatabaseEnv,
	fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
	const client = new pg.Client({ connectionString: env.DATABASE_URL });
	let closed = false;
	client.on("error", (error) => {
		// Ignore the close-time socket error from a normal client.end().
		if (!closed) console.error("Postgres client error", error);
	});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		closed = true;
		await client.end().catch((error) => {
			console.error("Postgres client close failed", error);
		});
	}
}

export type TenantLike = {
	orgId: string;
};

// Runs a tool's queries in one transaction with the company set for that
// transaction only: set_config(..., true) ends when the transaction commits or
// rolls back, so a pooled connection never keeps the last company. The company
// comes from the verified token (ctx), never from tool input. Every tool uses
// this helper, so row-level security policies can read app.tenant_id.
export async function forTenant<T>(
	env: DatabaseEnv,
	ctx: TenantLike,
	fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
	return withDb(env, async (client) => {
		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
			const result = await fn(client);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	});
}
