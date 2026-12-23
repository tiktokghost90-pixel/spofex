-- 0013: audit trail — who granted, verified, cancelled or removed access
ALTER TABLE grants ADD COLUMN added_by TEXT;
ALTER TABLE grants ADD COLUMN removed_by TEXT;
ALTER TABLE grants ADD COLUMN removed_at INTEGER;

ALTER TABLE orders ADD COLUMN verified_by TEXT;
ALTER TABLE orders ADD COLUMN verified_by_name TEXT;
ALTER TABLE orders ADD COLUMN cancelled_by TEXT;
ALTER TABLE orders ADD COLUMN cancelled_by_name TEXT;
