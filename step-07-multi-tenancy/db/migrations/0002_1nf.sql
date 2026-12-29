-- 0002: First normal form (1NF).
-- Rule: each cell holds one value, with no repeating groups.
-- The flat sheet packed several products into one cell (e.g. 'A; B') and kept
-- only order_id. We split those cells into one row per line and add line_no
-- so two lines of the same order are distinct rows: key (org_id, order_id, line_no).
-- Customer and product facts still repeat on every row (fixed by 2NF and 3NF).

CREATE TABLE staging.flat_sales_1nf (
	org_id text NOT NULL,
	order_id text NOT NULL,
	line_no integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text,
	customer_city text NOT NULL,
	product_name text NOT NULL,
	category text,
	unit_price numeric(12,4) NOT NULL,
	quantity integer NOT NULL,
	paid_on date,
	PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO staging.flat_sales_1nf
	(org_id, order_id, line_no, order_date, customer_name, customer_email, customer_city,
	 product_name, category, unit_price, quantity, paid_on)
SELECT
	org_id,
	order_id,
	row_number() OVER (PARTITION BY org_id, order_id ORDER BY flat_sales.ctid, i)::integer AS line_no,
	order_date,
	customer_name,
	customer_email,
	customer_city,
	btrim((string_to_array(product_name, ';'))[i]) AS product_name,
	coalesce(
		nullif(btrim((string_to_array(coalesce(category, ''), ';'))[i]), ''),
		nullif(btrim((string_to_array(coalesce(category, ''), ';'))[1]), '')
	) AS category,
	btrim((string_to_array(unit_price, ';'))[i])::numeric(12,4) AS unit_price,
	btrim((string_to_array(quantity, ';'))[i])::integer AS quantity,
	paid_on
FROM staging.flat_sales
CROSS JOIN LATERAL generate_subscripts(string_to_array(product_name, ';'), 1) AS s(i);
