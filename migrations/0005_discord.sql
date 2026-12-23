-- 0005: Discord bot support — matched guild member ID on orders
ALTER TABLE orders ADD COLUMN discord_member_id TEXT;
CREATE INDEX IF NOT EXISTS idx_orders_member ON orders(discord_member_id);
