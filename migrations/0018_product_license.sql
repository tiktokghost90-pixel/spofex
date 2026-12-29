-- Per-product Launcher license assignment.
-- Forward-only, additive. products.license_product stores the backend
-- product enum ('executor' | 'spoofer') that this store product grants.
-- NULL = unassigned — fulfillment falls back to the legacy
-- license_product_map name lookup, then fails with a clear error.
ALTER TABLE products ADD COLUMN license_product TEXT;
