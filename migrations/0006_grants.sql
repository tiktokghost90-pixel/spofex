-- 0006: timed role grants (/giveaccess) + per-plan Discord role

ALTER TABLE plans ADD COLUMN role_id TEXT;

CREATE TABLE IF NOT EXISTS grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id TEXT NOT NULL,
  discord_user TEXT,
  product_id TEXT,
  plan_id INTEGER NOT NULL,
  role_id TEXT NOT NULL,
  order_id TEXT,
  starts_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER DEFAULT 0,
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_grants_member ON grants(member_id);
CREATE INDEX IF NOT EXISTS idx_grants_expiry ON grants(revoked, expires_at);
