-- 0004: order tracking token + coupon table + txid uniqueness
-- NOTE: ALTER TABLE cannot be conditional in SQLite. If 'order_token'
-- already exists, skip that statement (see note below).

ALTER TABLE orders ADD COLUMN order_token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_txid_unique ON orders(tx_id) WHERE tx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_token ON orders(order_token);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  discount_percent INTEGER NOT NULL,
  active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);
