-- License-backend tracking for /giveaccess grants.
-- Forward-only, additive. Mirrors the order_items fulfillment pattern:
-- a stable externalId per logical grant + status/error for admin visibility
-- and CAS-guarded retries (no duplicate backend subscriptions).
--
-- license_status: NULL | 'processing' | 'done' | 'failed'
-- license_external_id: deterministic backend idempotency key
--   (giveaccess_{grantId}_{expiresAt}) — same grant+expiry replays dedupe.
ALTER TABLE grants ADD COLUMN license_status TEXT;
ALTER TABLE grants ADD COLUMN license_external_id TEXT;
ALTER TABLE grants ADD COLUMN license_error TEXT;
ALTER TABLE grants ADD COLUMN license_at INTEGER;
