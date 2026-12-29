-- 0003: Second normal form (2NF).
-- Rule: every non-key column depends on the whole key, not part of it.
-- The 1NF key is (org_id, order_id, line_no). Order-level facts (dates, customer
-- details, payment) repeat on every line and depend only on (org_id, order_id),
-- so they move to orders_2nf. Line facts stay in order_items_2nf, which points
-- to its order with the composite foreign key (org_id, order_id).
-- Product facts still repeat on every line (fixed by 3NF).

CREATE TABLE staging.orders_2nf (
	org_id text NOT NULL,
	order_id text NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text,
	customer_city text NOT NULL,
	paid_on date,
	PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_items_2nf (
	org_id text NOT NULL,
	order_id text NOT NULL,
	line_no integer NOT NULL,
	product_name text NOT NULL,
	category text,
	unit_price numeric(12,4) NOT NULL,
	quantity integer NOT NULL,
	PRIMARY KEY (org_id, order_id, line_no),
	FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id)
);

INSERT INTO staging.orders_2nf
	(org_id, order_id, order_date, customer_name, customer_email, customer_city, paid_on)
SELECT DISTINCT ON (org_id, order_id)
	org_id, order_id, order_date, customer_name, customer_email, customer_city, paid_on
FROM staging.flat_sales_1nf
ORDER BY org_id, order_id;

INSERT INTO staging.order_items_2nf
	(org_id, order_id, line_no, product_name, category, unit_price, quantity)
SELECT org_id, order_id, line_no, product_name, category, unit_price, quantity
FROM staging.flat_sales_1nf;
