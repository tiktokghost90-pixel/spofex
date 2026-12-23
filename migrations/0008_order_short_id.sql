-- 0008: short human-friendly order numbers (BH-0001) alongside UUID ids
ALTER TABLE orders ADD COLUMN short_id TEXT;
UPDATE orders SET short_id = 'BH-' || printf('%04d', rowid) WHERE short_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_short_id ON orders(short_id);
