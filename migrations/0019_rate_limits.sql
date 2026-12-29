-- 0019: distributed rate-limit counters (fixed window per bucket).
-- Used by checkRateLimitD1 for abuse-prone public endpoints (proof uploads).
-- Forward-only, additive — safe to apply to the live database.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);
