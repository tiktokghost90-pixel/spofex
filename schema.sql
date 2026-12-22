-- Cloudflare D1 Database Schema for RobRun Cheats Store
-- Run with: wrangler d1 execute spofex --file=./schema.sql

-- Products table
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  visible INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

-- Plans table (subscriptions with different durations)
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  label TEXT NOT NULL,
  duration_value INTEGER NOT NULL,
  duration_unit TEXT DEFAULT 'days',
  price_cents INTEGER NOT NULL,
  visible INTEGER DEFAULT 1,
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch()),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  UNIQUE(product_id, duration_value)
);

-- Codes table (stock management)
CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  plan_id INTEGER NOT NULL,
  code TEXT NOT NULL UNIQUE,
  status TEXT DEFAULT 'available',
  order_id TEXT,
  created_at INTEGER DEFAULT (unixepoch()),
  sold_at INTEGER,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES plans(id) ON DELETE CASCADE,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL
);

-- Orders table
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  email TEXT,
  discord TEXT NOT NULL,
  product_id TEXT NOT NULL,
  plan_id INTEGER NOT NULL,
  quantity INTEGER DEFAULT 1,
  amount_cents INTEGER NOT NULL,
  payment_method TEXT NOT NULL,
  payment_status TEXT DEFAULT 'pending',
  tx_id TEXT,
  proof_image_url TEXT,
  coupon_code TEXT,
  discount_amount INTEGER DEFAULT 0,
  status TEXT DEFAULT 'pending',
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch()),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES plans(id) ON DELETE CASCADE
);

-- Settings table (admin configuration)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER DEFAULT (unixepoch())
);

-- Indexes for better performance
CREATE INDEX IF NOT EXISTS idx_plans_product ON plans(product_id);
CREATE INDEX IF NOT EXISTS idx_codes_product_plan ON codes(product_id, plan_id, status);
CREATE INDEX IF NOT EXISTS idx_codes_status ON codes(status);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_discord ON orders(discord);

-- Insert default settings
INSERT OR IGNORE INTO settings (key, value) VALUES
('discord_invite', ''),
('discord_webhook', ''),
('discord_username', ''),
('admin_tag_name', ''),
('accent_color', '#6366f1'),
('logo_url', ''),
('binance_id', ''),
('usdt_address', ''),
('usdt_network', 'TRC20'),
('binance_icon_url', ''),
('usdt_icon_url', ''),
('other_payment_icon_url', '');

-- Insert default product (Spoofer)
INSERT OR IGNORE INTO products (id, name, description, image_url) VALUES
('spoofer', 'Spoofer', 'Premium spoofer software with advanced features and undetectable protection.', '');

-- Insert default plans for Spoofer
INSERT OR IGNORE INTO plans (product_id, label, duration_value, duration_unit, price_cents) VALUES
('spoofer', '1 Week', 1, 'weeks', 500),
('spoofer', '2 Weeks', 2, 'weeks', 1000),
('spoofer', '1 Month', 1, 'months', 2000),
('spoofer', 'Lifetime', 999, 'years', 5000);

-- Insert sample codes for testing (in production, add your real codes)
-- INSERT INTO codes (product_id, plan_id, code) VALUES
-- ('spoofer', 1, 'TEST-WEEK-001'),
-- ('spoofer', 1, 'TEST-WEEK-002'),
-- ('spoofer', 2, 'TEST-2WEEK-001'),
-- ('spoofer', 3, 'TEST-MONTH-001'),
-- ('spoofer', 4, 'TEST-LIFETIME-001');
