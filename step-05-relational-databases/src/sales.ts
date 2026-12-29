import type pg from "pg";

// Every query below is fixed SQL that this file owns. The model chooses a
// named question and fills in typed parameters; it never supplies SQL.
// The company comes from the verified token (tenant.orgId), never from input.

export const QUESTION_NAMES = [
	"monthly_revenue",
	"top_products",
	"top_customers",
	"revenue_by_category",
	"orders_per_month",
	"average_order_value",
	"sales_by_city",
	"customer_revenue",
	"product_sales",
	"unpaid_orders",
] as const;

export type QuestionName = (typeof QUESTION_NAMES)[number];

export type Row = Record<string, string | number | null>;

const QUESTION_LABELS: Record<QuestionName, string> = {
	monthly_revenue: "Monthly revenue",
	top_products: "Top 5 products by revenue",
	top_customers: "Top 5 customers by revenue",
	revenue_by_category: "Revenue by category",
	orders_per_month: "Orders per month",
	average_order_value: "Average order value",
	sales_by_city: "Sales by customer city",
	customer_revenue: "Revenue for one customer",
	product_sales: "Sales for one product",
	unpaid_orders: "Unpaid orders",
};

export async function runBusinessQuestion(
	client: pg.Client,
	orgId: string,
	question: QuestionName,
	params: { customerName?: string; productName?: string } = {},
): Promise<{ summary: string; rows: Row[] }> {
	let result: pg.QueryResult<Row>;
	switch (question) {
		case "monthly_revenue":
			result = await client.query<Row>(
				`SELECT to_char(o.order_date, 'YYYY-MM') AS month,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue,
				        count(DISTINCT o.order_id)::int AS orders
				   FROM sales.orders o
				   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				  WHERE o.org_id = $1
				  GROUP BY 1
				  ORDER BY 1`,
				[orgId],
			);
			break;
		case "top_products":
			result = await client.query<Row>(
				`SELECT p.name AS product,
				        sum(i.quantity)::int AS units,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
				   FROM sales.order_items i
				   JOIN sales.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
				  WHERE i.org_id = $1
				  GROUP BY p.name
				  ORDER BY revenue DESC, p.name
				  LIMIT 5`,
				[orgId],
			);
			break;
		case "top_customers":
			result = await client.query<Row>(
				`SELECT c.name AS customer,
				        count(DISTINCT o.order_id)::int AS orders,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
				   FROM sales.orders o
				   JOIN sales.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
				   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				  WHERE o.org_id = $1
				  GROUP BY c.name
				  ORDER BY revenue DESC, c.name
				  LIMIT 5`,
				[orgId],
			);
			break;
		case "revenue_by_category":
			result = await client.query<Row>(
				`SELECT cat.name AS category,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
				   FROM sales.order_items i
				   JOIN sales.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
				   JOIN sales.categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
				  WHERE i.org_id = $1
				  GROUP BY cat.name
				  ORDER BY revenue DESC, cat.name`,
				[orgId],
			);
			break;
		case "orders_per_month":
			result = await client.query<Row>(
				`SELECT to_char(order_date, 'YYYY-MM') AS month,
				        count(*)::int AS orders
				   FROM sales.orders
				  WHERE org_id = $1
				  GROUP BY 1
				  ORDER BY 1`,
				[orgId],
			);
			break;
		case "average_order_value":
			result = await client.query<Row>(
				`SELECT count(*)::int AS orders,
				        round(avg(total), 2)::float8 AS average_order_value
				   FROM (
				     SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
				       FROM sales.orders o
				       JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				      WHERE o.org_id = $1
				      GROUP BY o.order_id
				   ) per_order`,
				[orgId],
			);
			break;
		case "sales_by_city":
			result = await client.query<Row>(
				`SELECT c.city,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
				   FROM sales.orders o
				   JOIN sales.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
				   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				  WHERE o.org_id = $1
				  GROUP BY c.city
				  ORDER BY revenue DESC, c.city`,
				[orgId],
			);
			break;
		case "customer_revenue":
			result = await client.query<Row>(
				`SELECT c.name AS customer,
				        count(DISTINCT o.order_id)::int AS orders,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
				   FROM sales.customers c
				   JOIN sales.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
				   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				  WHERE c.org_id = $1 AND lower(c.name) = lower($2)
				  GROUP BY c.name`,
				[orgId, params.customerName ?? ""],
			);
			break;
		case "product_sales":
			result = await client.query<Row>(
				`SELECT p.name AS product,
				        p.list_price::float8 AS list_price,
				        coalesce(sum(i.quantity), 0)::int AS units,
				        round(coalesce(sum(i.quantity * i.unit_price), 0), 2)::float8 AS revenue
				   FROM sales.products p
				   LEFT JOIN sales.order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
				  WHERE p.org_id = $1 AND lower(p.name) = lower($2)
				  GROUP BY p.name, p.list_price`,
				[orgId, params.productName ?? ""],
			);
			break;
		case "unpaid_orders":
			result = await client.query<Row>(
				`SELECT o.order_id,
				        c.name AS customer,
				        to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
				        round(sum(i.quantity * i.unit_price), 2)::float8 AS total
				   FROM sales.orders o
				   JOIN sales.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
				   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
				  WHERE o.org_id = $1 AND o.paid_on IS NULL
				  GROUP BY o.order_id, c.name, o.order_date
				  ORDER BY o.order_date`,
				[orgId],
			);
			break;
	}
	const label = QUESTION_LABELS[question];
	const summary =
		result.rows.length === 0
			? `${label}: no matching data for this company.`
			: `${label}: ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}.`;
	return { summary, rows: result.rows };
}

export type SchemaColumn = {
	name: string;
	dataType: string;
	nullable: boolean;
	defaultValue: string | null;
};

export type SchemaTable = {
	schema: string;
	name: string;
	columns: SchemaColumn[];
	primaryKey: string[];
	foreignKeys: Array<{
		columns: string[];
		references: { schema: string; table: string; columns: string[] };
	}>;
};

export async function describeSchema(client: pg.Client): Promise<SchemaTable[]> {
	const tablesRes = await client.query<{ table_schema: string; table_name: string }>(
		`SELECT table_schema, table_name
		   FROM information_schema.tables
		  WHERE table_schema IN ('sales', 'staging') AND table_type = 'BASE TABLE'
		  ORDER BY table_schema, table_name`,
	);
	const columnsRes = await client.query<{
		table_schema: string;
		table_name: string;
		column_name: string;
		data_type: string;
		is_nullable: string;
		column_default: string | null;
	}>(
		`SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default
		   FROM information_schema.columns
		  WHERE table_schema IN ('sales', 'staging')
		  ORDER BY table_schema, table_name, ordinal_position`,
	);
	const constraintsRes = await client.query<{
		schema: string;
		table_name: string;
		type: string;
		columns: string[];
		ref_schema: string | null;
		ref_table: string | null;
		ref_columns: string[] | null;
	}>(
		`SELECT n.nspname AS schema,
		        cl.relname AS table_name,
		        con.contype AS type,
		        coalesce((
		          SELECT json_agg(att.attname ORDER BY k.ord)
		            FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
		            JOIN pg_attribute att ON att.attrelid = cl.oid AND att.attnum = k.attnum
		        ), '[]'::json) AS columns,
		        fn.nspname AS ref_schema,
		        fcl.relname AS ref_table,
		        coalesce((
		          SELECT json_agg(att.attname ORDER BY k.ord)
		            FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
		            JOIN pg_attribute att ON att.attrelid = fcl.oid AND att.attnum = k.attnum
		        ), '[]'::json) AS ref_columns
		   FROM pg_constraint con
		   JOIN pg_class cl ON cl.oid = con.conrelid
		   JOIN pg_namespace n ON n.oid = cl.relnamespace
		   LEFT JOIN pg_class fcl ON fcl.oid = con.confrelid
		   LEFT JOIN pg_namespace fn ON fn.oid = fcl.relnamespace
		  WHERE n.nspname IN ('sales', 'staging') AND con.contype IN ('p', 'u', 'f')
		  ORDER BY n.nspname, cl.relname, con.contype, con.conname`,
	);

	return tablesRes.rows.map((table) => {
		const constraints = constraintsRes.rows.filter(
			(row) => row.schema === table.table_schema && row.table_name === table.table_name,
		);
		return {
			schema: table.table_schema,
			name: table.table_name,
			columns: columnsRes.rows
				.filter(
					(col) =>
						col.table_schema === table.table_schema && col.table_name === table.table_name,
				)
				.map((col) => ({
					name: col.column_name,
					dataType: col.data_type,
					nullable: col.is_nullable === "YES",
					defaultValue: col.column_default,
				})),
			primaryKey:
				constraints.find((row) => row.type === "p")?.columns ?? [],
			foreignKeys: constraints
				.filter((row) => row.type === "f")
				.map((row) => ({
					columns: row.columns,
					references: {
						schema: row.ref_schema ?? "",
						table: row.ref_table ?? "",
						columns: row.ref_columns ?? [],
					},
				})),
		};
	});
}

export type CompareQuestion = "total_revenue" | "revenue_by_city";

export async function compareDesigns(
	client: pg.Client,
	orgId: string,
	question: CompareQuestion,
): Promise<{
	question: CompareQuestion;
	flat: Row[];
	normalized: Row[];
	differences: Row[];
	anomalies: string[];
}> {
	// The flat sheet cannot sum a cell that holds several values ('12.00; 4.50'),
	// so those rows are excluded from the flat side; the normalized side keeps all.
	const singleValueFilter =
		"org_id = $1 AND product_name NOT LIKE '%;%' AND unit_price NOT LIKE '%;%' AND quantity NOT LIKE '%;%'";

	const multiRows = await client.query<{ order_id: string }>(
		`SELECT DISTINCT order_id
		   FROM staging.flat_sales
		  WHERE org_id = $1
		    AND (product_name LIKE '%;%' OR unit_price LIKE '%;%' OR quantity LIKE '%;%')
		  ORDER BY order_id`,
		[orgId],
	);
	const anomalies: string[] = [];
	if (multiRows.rows.length > 0) {
		anomalies.push(
			`The flat sheet has ${multiRows.rows.length} order(s) with several values in one cell (${multiRows.rows
				.map((r) => r.order_id)
				.join(", ")}); those lines cannot be summed and are left out of the flat result.`,
		);
	}

	if (question === "total_revenue") {
		const flat = await client.query<Row>(
			`SELECT round(coalesce(sum(unit_price::numeric * quantity::int), 0), 2)::float8 AS revenue,
			        count(*)::int AS lines
			   FROM staging.flat_sales
			  WHERE ${singleValueFilter}`,
			[orgId],
		);
		const normalized = await client.query<Row>(
			`SELECT round(coalesce(sum(i.quantity * i.unit_price), 0), 2)::float8 AS revenue,
			        count(*)::int AS lines
			   FROM sales.order_items i
			  WHERE i.org_id = $1`,
			[orgId],
		);
		const flatRow = flat.rows[0] ?? { revenue: 0, lines: 0 };
		const normRow = normalized.rows[0] ?? { revenue: 0, lines: 0 };
		const differences: Row[] = [];
		if (flatRow.revenue !== normRow.revenue || flatRow.lines !== normRow.lines) {
			differences.push({
				metric: "revenue",
				flat: flatRow.revenue,
				normalized: normRow.revenue,
			});
			differences.push({ metric: "lines", flat: flatRow.lines, normalized: normRow.lines });
		}
		return { question, flat: flat.rows, normalized: normalized.rows, differences, anomalies };
	}

	// revenue_by_city
	const flat = await client.query<Row>(
		`SELECT customer_city AS city,
		        round(sum(unit_price::numeric * quantity::int), 2)::float8 AS revenue
		   FROM staging.flat_sales
		  WHERE ${singleValueFilter}
		  GROUP BY customer_city
		  ORDER BY customer_city`,
		[orgId],
	);
	const normalized = await client.query<Row>(
		`SELECT c.city,
		        round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
		   FROM sales.orders o
		   JOIN sales.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		   JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
		  WHERE o.org_id = $1
		  GROUP BY c.city
		  ORDER BY c.city`,
		[orgId],
	);

	const inTwoCities = await client.query<{ customer_name: string; cities: string }>(
		`SELECT customer_name, string_agg(DISTINCT customer_city, ', ') AS cities
		   FROM staging.flat_sales
		  WHERE org_id = $1
		  GROUP BY customer_name
		 HAVING count(DISTINCT customer_city) > 1`,
		[orgId],
	);
	for (const row of inTwoCities.rows) {
		anomalies.push(
			`${row.customer_name} appears in more than one city in the flat sheet (${row.cities}), so its sales are split across cities; the normalized customers table keeps one city.`,
		);
	}

	const flatByCity = new Map(flat.rows.map((r) => [String(r.city), r.revenue]));
	const normByCity = new Map(normalized.rows.map((r) => [String(r.city), r.revenue]));
	const cities = [...new Set([...flatByCity.keys(), ...normByCity.keys()])].sort();
	const differences: Row[] = [];
	for (const city of cities) {
		const flatValue = flatByCity.get(city) ?? 0;
		const normValue = normByCity.get(city) ?? 0;
		if (flatValue !== normValue) {
			differences.push({ city, flat: flatValue, normalized: normValue });
		}
	}
	return { question, flat: flat.rows, normalized: normalized.rows, differences, anomalies };
}
