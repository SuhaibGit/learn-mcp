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
