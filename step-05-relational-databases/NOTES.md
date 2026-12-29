Live server: https://learn-mcp-step-05.m-suhaib1906.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon

## Design walkthrough: from the flat spreadsheet to 3NF

The year of sales arrives as one flat sheet: 60 rows loaded into `staging.flat_sales`, one row per order line, with the customer's name, email and city and the product's name, category and price repeated on every row. Three cells pack several products into one cell (`'Shipping Labels; Packing Tape'`), and the same fact disagrees with itself: Harbor Hardware has two cities, `Nitrile Gloves` has two prices, and `Safety Gloves (M)` appears under two categories.

### First normal form (1NF) — `0002_1nf.sql`
- Rule: each cell holds one value, with no repeating groups.
- Broken columns: `product_name`, `category`, `unit_price` and `quantity` in `staging.flat_sales` hold `;`-separated lists (e.g. order `SO-1011`).
- Fix: split each list into one row per line and add `line_no`, keyed by `(org_id, order_id, line_no)`. The 60 flat rows become 63 line rows. Customer and product facts still repeat on every row.

### Second normal form (2NF) — `0003_2nf.sql`
- Rule: every non-key column depends on the whole key, not part of it.
- Broken: with key `(org_id, order_id, line_no)`, `order_date`, `customer_name`, `customer_email`, `customer_city` and `paid_on` depend only on `(org_id, order_id)`; they repeated on every line.
- Fix: order-level facts move to `staging.orders_2nf` (47 rows, key `(org_id, order_id)`). Line facts stay in `staging.order_items_2nf` (63 rows), pointing to the order with the composite foreign key `(org_id, order_id)`.

### Third normal form (3NF) — `0004_3nf.sql`
- Rule: no non-key column depends on another non-key column; each fact lives where the thing it describes lives.
- Broken: customer details in `orders_2nf` depend on the customer, not the order (Harbor Hardware still had two cities); `category` in `order_items_2nf` depends on the product, not the line.
- Fix — `sales` schema:
  - `customers (org_id, customer_id)` — name, email, city once per customer. Where the sheet disagreed, the latest order's city wins.
  - `categories (org_id, category_id)` — one name per category.
  - `products (org_id, product_id)` — name, `category_id`, `list_price` (today's catalog price; where the sheet disagreed, the latest order line's category and price win).
  - `orders (org_id, order_id)` — `customer_id` foreign key, `order_date`, `paid_on`.
  - `order_items (org_id, order_id, line_no)` — `product_id` foreign key, `quantity`, `unit_price`.
- **Copy on purpose:** `order_items.unit_price` stays on each line because it is the price when the sale happened; a later catalog price change must not rewrite old orders. `products.list_price` is separate.
- **Tenant keys:** every table carries `org_id`, and every primary key and foreign key includes it (e.g. `(org_id, order_id, line_no)` and `(org_id, product_id)`), so no row can point at another company's row. Constraints: `NOT NULL`, `UNIQUE (org_id, name)`, `CHECK (quantity > 0)`, `CHECK (list_price >= 0)`, `CHECK (unit_price >= 0)`.

`staging.flat_sales` is kept for `compare_designs`; the 1NF and 2NF helper tables are dropped once the data has moved.

## ER diagram

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--|{ ORDER_ITEMS : contains
    CATEGORIES ||--o{ PRODUCTS : groups
    PRODUCTS ||--o{ ORDER_ITEMS : "sold as"

    CUSTOMERS {
        text org_id PK
        int customer_id PK
        text name
        text email
        text city
    }
    CATEGORIES {
        text org_id PK
        int category_id PK
        text name
    }
    PRODUCTS {
        text org_id PK
        int product_id PK
        text name
        int category_id FK
        numeric list_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        int customer_id FK
        date order_date
        date paid_on
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK
        int line_no PK
        int product_id FK
        int quantity
        numeric unit_price "copy on purpose"
    }
```

## What I tested
- Applied migrations on a fresh Neon branch with `npm run db:migrate`.
- Seeded a company with `npm run db:seed <org_id>`.
- Tested in Claude and ChatGPT (screenshots `claude.png`, `chatgpt.png`).

## Reflection
- what I learned: 3NF — how it moves customer and product facts into their own tables so each fact is stored once.
- what was hard and how I got past it: I kept mixing up the normal forms; I got past it by walking through the migrations step by step and seeing which problem each one fixed.
- what I will learn next on my own: I will learn more about schema normalization.
