-- 0014: manual product ordering on the storefront
ALTER TABLE products ADD COLUMN sort_order INTEGER DEFAULT 0;
UPDATE products SET sort_order = rowid;
