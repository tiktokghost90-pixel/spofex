-- License backend integration: OAuth state, order license status,
-- per-item fulfillment/delivery tracking. Forward-only, additive.

-- Single-use OAuth state values (hashed at rest)
CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  order_id TEXT,
  order_token TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);

-- Order-level license fulfillment state
ALTER TABLE orders ADD COLUMN discord_verified_at INTEGER;
ALTER TABLE orders ADD COLUMN license_status TEXT NOT NULL DEFAULT 'none';
-- 'none' | 'pending' | 'processing' | 'fulfilled' | 'partial' | 'failed' | 'unsupported'
ALTER TABLE orders ADD COLUMN fulfillment_claim TEXT;
ALTER TABLE orders ADD COLUMN fulfillment_claim_at INTEGER;
ALTER TABLE orders ADD COLUMN license_fulfilled_at INTEGER;

-- Per-item fulfillment state (one row per purchased item)
ALTER TABLE order_items ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT 'pending';
-- 'pending' | 'processing' | 'fulfilled' | 'failed' | 'unsupported'
ALTER TABLE order_items ADD COLUMN external_id TEXT;
ALTER TABLE order_items ADD COLUMN license_key TEXT;          -- AES-GCM encrypted, server-side only
ALTER TABLE order_items ADD COLUMN key_id TEXT;               -- backend Key _id for reveal/recovery
ALTER TABLE order_items ADD COLUMN backend_subscription_id TEXT;
ALTER TABLE order_items ADD COLUMN delivery_status TEXT;      -- 'pending' | 'sent' | 'failed'
ALTER TABLE order_items ADD COLUMN delivery_error TEXT;
ALTER TABLE order_items ADD COLUMN fulfillment_error TEXT;
ALTER TABLE order_items ADD COLUMN fulfilled_at INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_items_external_id
  ON order_items(external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_fulfillment
  ON order_items(fulfillment_status);
