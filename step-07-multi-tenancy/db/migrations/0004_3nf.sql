-- 0004: Third normal form (3NF).
-- Rule: no non-key column depends on another non-key column; each fact lives
-- in the table for the thing it describes.
-- Customer details move from orders to customers; category and product details
-- move from order_items to categories and products. Every business table is
-- owned by a company (org_id), and every primary and foreign key includes it,
-- so no row can point at another company's row.
-- unit_price stays on order_items on purpose: the price when the sale happened
-- must not change when products.list_price (today's catalog price) changes.

CREATE SCHEMA sales;

CREATE TABLE sales.customers (
	org_id text NOT NULL,
	customer_id integer NOT NULL,
	name text NOT NULL,
	email text NOT NULL,
	city text NOT NULL,
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, name)
);

CREATE TABLE sales.categories (
	org_id text NOT NULL,
	category_id integer NOT NULL,
	name text NOT NULL,
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE sales.products (
	org_id text NOT NULL,
	product_id integer NOT NULL,
	name text NOT NULL,
	category_id integer NOT NULL,
	list_price numeric(12,4) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, category_id)
);

CREATE TABLE sales.orders (
	org_id text NOT NULL,
	order_id text NOT NULL,
	customer_id integer NOT NULL,
	order_date date NOT NULL,
	paid_on date,
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)
);

CREATE TABLE sales.order_items (
	org_id text NOT NULL,
	order_id text NOT NULL,
	line_no integer NOT NULL,
	product_id integer NOT NULL,
	quantity integer NOT NULL CHECK (quantity > 0),
	unit_price numeric(12,4) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, line_no),
	FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, product_id)
);

-- Customers: one row per customer name. Where the sheet disagreed (Harbor
-- Hardware in two cities), keep the city from that customer's latest order.
WITH ranked AS (
	SELECT
		org_id, customer_name, customer_email, customer_city,
		row_number() OVER (PARTITION BY org_id, customer_name ORDER BY order_date DESC, customer_city) AS rn
	FROM staging.orders_2nf
)
INSERT INTO sales.customers (org_id, customer_id, name, email, city)
SELECT
	org_id,
	row_number() OVER (PARTITION BY org_id ORDER BY customer_name)::integer,
	customer_name,
	coalesce(customer_email, ''),
	customer_city
FROM ranked
WHERE rn = 1;

INSERT INTO sales.categories (org_id, category_id, name)
SELECT
	org_id,
	row_number() OVER (PARTITION BY org_id ORDER BY category)::integer,
	category
FROM (
	SELECT DISTINCT org_id, category
	FROM staging.order_items_2nf
	WHERE category IS NOT NULL
) c;

-- Products: one row per product name. Where the sheet disagreed on category
-- or price, keep the values from the product's latest order line; that price
-- becomes today's catalog price (list_price).
WITH ranked AS (
	SELECT
		i.org_id, i.product_name, i.category, i.unit_price,
		row_number() OVER (
			PARTITION BY i.org_id, i.product_name
			ORDER BY o.order_date DESC, i.order_id DESC, i.line_no DESC
		) AS rn
	FROM staging.order_items_2nf i
	JOIN staging.orders_2nf o USING (org_id, order_id)
)
INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
SELECT
	r.org_id,
	row_number() OVER (PARTITION BY r.org_id ORDER BY r.product_name)::integer,
	r.product_name,
	c.category_id,
	r.unit_price
FROM ranked r
JOIN sales.categories c ON c.org_id = r.org_id AND c.name = r.category
WHERE r.rn = 1;

INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on)
SELECT o.org_id, o.order_id, c.customer_id, o.order_date, o.paid_on
FROM staging.orders_2nf o
JOIN sales.customers c ON c.org_id = o.org_id AND c.name = o.customer_name;

-- Line unit_price is copied from the order line (price on the day of sale).
INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT i.org_id, i.order_id, i.line_no, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf i
JOIN sales.products p ON p.org_id = i.org_id AND p.name = i.product_name;

-- Keep staging.flat_sales (compare_designs reads it); drop the 1NF/2NF helpers.
DROP TABLE staging.order_items_2nf;
DROP TABLE staging.orders_2nf;
DROP TABLE staging.flat_sales_1nf;
