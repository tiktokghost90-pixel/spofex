-- Backend revocation tracking for cancelled orders.
-- Forward-only, additive. Per order_items unit-group status + order rollup.

-- Per-item backend revoke state:
--   'none' | 'pending' | 'succeeded' | 'failed' | 'manual_review'
ALTER TABLE order_items ADD COLUMN backend_revoke_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE order_items ADD COLUMN backend_revoke_error TEXT;
ALTER TABLE order_items ADD COLUMN backend_revoke_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN backend_revoke_at INTEGER;
-- Claim token for concurrent retry/cancel safety (stale after 10 min)
ALTER TABLE order_items ADD COLUMN backend_revoke_claim TEXT;
ALTER TABLE order_items ADD COLUMN backend_revoke_claim_at INTEGER;

-- Order-level rollup shown to admins:
--   'none' | 'pending' | 'succeeded' | 'failed' | 'manual_review'
ALTER TABLE orders ADD COLUMN revoke_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE orders ADD COLUMN revoke_error TEXT;
