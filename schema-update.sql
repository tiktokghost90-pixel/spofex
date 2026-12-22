-- Update schema to add order_token and unique constraint on tx_id

-- Add order_token column to orders table
ALTER TABLE orders ADD COLUMN order_token TEXT;

-- Create unique index on tx_id (if not already exists)
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_txid_unique ON orders(tx_id) WHERE tx_id IS NOT NULL;

-- Create index on order_token for faster lookups
CREATE INDEX IF NOT EXISTS idx_orders_token ON orders(order_token);

-- Create coupons table if not exists
CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  discount_percent INTEGER NOT NULL,
  active INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);
