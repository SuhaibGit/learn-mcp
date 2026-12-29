-- 0001: The messy flat sales spreadsheet, loaded into a staging schema.
-- One row is one line of an order. Customer and product facts repeat on every row,
-- some cells hold several values, and the same fact has different spellings/prices
-- in different rows. We will normalize this step by step.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
	org_id text NOT NULL DEFAULT 'demo',
	order_id text NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text,
	customer_city text NOT NULL,
	product_name text NOT NULL,
	category text,
	unit_price text NOT NULL,
	quantity text NOT NULL,
	paid_on date
);

INSERT INTO staging.flat_sales
	(org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity, paid_on)
VALUES
	-- January
	('demo', 'SO-1001', '2025-01-08', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Packing Tape', 'Packaging', '4.50', '12', '2025-01-07'),
	('demo', 'SO-1001', '2025-01-08', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Shipping Labels', 'Packaging', '12.00', '3', '2025-01-07'),
	('demo', 'SO-1002', '2025-01-15', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Nitrile Gloves', 'Safety', '9.50', '20', '2025-01-14'),
	('demo', 'SO-1003', '2025-01-22', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Moving Box (Large)', 'Packaging', '2.75', '100', '2025-01-21'),
	('demo', 'SO-1003', '2025-01-22', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Packing Tape', 'Packaging', '4.50', '48', '2025-01-21'),
	-- February
	('demo', 'SO-1004', '2025-02-04', 'Harbor Hardware', 'orders@harborhardware.example', 'Seattle', 'Safety Glasses', 'Safety', '6.25', '15', '2025-02-03'),
	('demo', 'SO-1005', '2025-02-11', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Shipping Labels', 'Packaging', '12.00', '5', '2025-02-10'),
	('demo', 'SO-1005', '2025-02-11', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Desk Wipes', 'Cleaning', '7.80', '10', '2025-02-10'),
	('demo', 'SO-1006', '2025-02-19', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Nitrile Gloves', 'Safety', '10.00', '25', '2025-02-18'),
	('demo', 'SO-1007', '2025-02-27', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Industrial Degreaser', 'Cleaning', '18.40', '8', '2025-02-26'),
	-- March
	('demo', 'SO-1008', '2025-03-05', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Moving Box (Large)', 'Packaging', '2.75', '60', '2025-03-04'),
	('demo', 'SO-1008', '2025-03-05', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Bubble Wrap Roll', 'Packaging', '14.90', '6', '2025-03-04'),
	('demo', 'SO-1009', '2025-03-13', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Nitrile Gloves', 'Safety', '9.50', '30', '2025-03-12'),
	('demo', 'SO-1010', '2025-03-20', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Packing Tape', 'Packaging', '4.50', '24', '2025-03-19'),
	('demo', 'SO-1011', '2025-03-28', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Shipping Labels; Packing Tape', 'Packaging; Packaging', '12.00; 4.50', '4; 10', '2025-03-27'),
	-- April
	('demo', 'SO-1012', '2025-04-02', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Safety Glasses', 'Safety', '6.25', '20', '2025-04-01'),
	('demo', 'SO-1012', '2025-04-02', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Industrial Degreaser', 'Cleaning', '18.40', '12', '2025-04-01'),
	('demo', 'SO-1013', '2025-04-10', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Desk Wipes', 'Cleaning', '7.80', '16', '2025-04-09'),
	('demo', 'SO-1014', '2025-04-17', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Moving Box (Large)', 'Packaging', '2.75', '80', '2025-04-16'),
	('demo', 'SO-1015', '2025-04-24', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Safety Gloves (M)', 'Packaging', '9.50', '18', '2025-04-23'),
	-- May
	('demo', 'SO-1016', '2025-05-06', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Bubble Wrap Roll', 'Packaging', '14.90', '4', '2025-05-05'),
	('demo', 'SO-1016', '2025-05-06', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Desk Wipes', 'Cleaning', '7.80', '12', '2025-05-05'),
	('demo', 'SO-1017', '2025-05-14', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Packing Tape', 'Packaging', '4.50', '36', '2025-05-13'),
	('demo', 'SO-1018', '2025-05-21', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Safety Gloves (M)', 'Safety', '9.50', '24', '2025-05-20'),
	('demo', 'SO-1019', '2025-05-29', 'Harbor Hardware', 'orders@harborhardware.example', 'Seattle', 'Shipping Labels', 'Packaging', '12.00', '6', '2025-05-28'),
	-- June
	('demo', 'SO-1020', '2025-06-04', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Packing Tape', 'Packaging', '4.50', '30', '2025-06-03'),
	('demo', 'SO-1020', '2025-06-04', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Safety Glasses', 'Safety', '6.25', '12', '2025-06-03'),
	('demo', 'SO-1021', '2025-06-12', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Industrial Degreaser', 'Cleaning', '18.40', '6', '2025-06-11'),
	('demo', 'SO-1022', '2025-06-19', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Moving Box (Large)', 'Packaging', '2.75', '120', '2025-06-18'),
	('demo', 'SO-1023', '2025-06-26', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Nitrile Gloves; Desk Wipes', 'Safety; Cleaning', '9.50; 7.80', '20; 8', '2025-06-25'),
	-- July
	('demo', 'SO-1024', '2025-07-03', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Bubble Wrap Roll', 'Packaging', '14.90', '8', '2025-07-02'),
	('demo', 'SO-1024', '2025-07-03', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Packing Tape', 'Packaging', '4.50', '24', '2025-07-02'),
	('demo', 'SO-1025', '2025-07-11', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Safety Gloves (M)', 'Safety', '10.00', '36', '2025-07-10'),
	('demo', 'SO-1026', '2025-07-18', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Shipping Labels', 'Packaging', '12.00', '8', '2025-07-17'),
	('demo', 'SO-1027', '2025-07-25', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Industrial Degreaser', 'Cleaning', '18.40', '10', '2025-07-24'),
	-- August
	('demo', 'SO-1028', '2025-08-06', 'Harbor Hardware', 'orders@harborhardware.example', 'Seattle', 'Moving Box (Large)', 'Packaging', '2.75', '50', '2025-08-05'),
	('demo', 'SO-1029', '2025-08-14', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Safety Glasses', 'Safety', '6.25', '14', '2025-08-13'),
	('demo', 'SO-1029', '2025-08-14', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Desk Wipes', 'Cleaning', '7.80', '9', '2025-08-13'),
	('demo', 'SO-1030', '2025-08-21', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Packing Tape', 'Packaging', '4.50', '18', '2025-08-20'),
	('demo', 'SO-1031', '2025-08-28', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Bubble Wrap Roll; Shipping Labels', 'Packaging', '14.90; 12.00', '3; 4', '2025-08-27'),
	-- September
	('demo', 'SO-1032', '2025-09-04', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Nitrile Gloves', 'Safety', '9.50', '22', '2025-09-03'),
	('demo', 'SO-1033', '2025-09-11', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Packing Tape', 'Packaging', '4.50', '60', '2025-09-10'),
	('demo', 'SO-1034', '2025-09-18', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Industrial Degreaser', 'Cleaning', '18.40', '15', '2025-09-17'),
	('demo', 'SO-1035', '2025-09-25', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Moving Box (Large)', 'Packaging', '2.75', '70', '2025-09-24'),
	-- October
	('demo', 'SO-1036', '2025-10-02', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Safety Gloves (M)', 'Safety', '9.50', '20', '2025-10-01'),
	('demo', 'SO-1037', '2025-10-09', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Shipping Labels', 'Packaging', '12.00', '10', '2025-10-08'),
	('demo', 'SO-1037', '2025-10-09', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Desk Wipes', 'Cleaning', '7.80', '10', '2025-10-08'),
	('demo', 'SO-1038', '2025-10-16', 'Harbor Hardware', 'orders@harborhardware.example', 'Seattle', 'Bubble Wrap Roll', 'Packaging', '14.90', '5', '2025-10-15'),
	('demo', 'SO-1039', '2025-10-23', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Safety Glasses', 'Safety', '6.25', '25', '2025-10-22'),
	('demo', 'SO-1040', '2025-10-30', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Industrial Degreaser', 'Cleaning', '18.40', '10', '2025-10-29'),
	-- November
	('demo', 'SO-1041', '2025-11-06', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Packing Tape', 'Packaging', '4.50', '40', '2025-11-05'),
	('demo', 'SO-1042', '2025-11-13', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Nitrile Gloves', 'Safety', '10.00', '30', '2025-11-12'),
	('demo', 'SO-1042', '2025-11-13', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Safety Glasses', 'Safety', '6.25', '16', '2025-11-12'),
	('demo', 'SO-1043', '2025-11-20', 'Harbor Hardware', 'orders@harborhardware.example', 'Portland', 'Moving Box (Large)', 'Packaging', '2.75', '90', '2025-11-19'),
	('demo', 'SO-1044', '2025-11-27', 'Lakeside Distribution', 'purchasing@lakeside.example', 'Spokane', 'Desk Wipes', 'Cleaning', '7.80', '14', '2025-11-26'),
	-- December
	('demo', 'SO-1045', '2025-12-04', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Shipping Labels', 'Packaging', '12.00', '6', '2025-12-03'),
	('demo', 'SO-1045', '2025-12-04', 'Cedar & Co. Supplies', 'buying@cedarco.example', 'Seattle', 'Packing Tape', 'Packaging', '4.50', '36', '2025-12-03'),
	('demo', 'SO-1046', '2025-12-11', 'Bluebird Office Group', 'office@bluebirdgroup.example', 'Tacoma', 'Bubble Wrap Roll', 'Packaging', '14.90', '7', '2025-12-10'),
	('demo', 'SO-1047', '2025-12-18', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Safety Gloves (M)', 'Safety', '10.00', '24', '2025-12-17'),
	('demo', 'SO-1047', '2025-12-18', 'Northgate Retail', 'orders@northgateretail.example', 'Portland', 'Industrial Degreaser', 'Cleaning', '18.40', '12', '2025-12-17');
