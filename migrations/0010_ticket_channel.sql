-- 0010: track the Discord ticket channel per order (support + approval tickets)
ALTER TABLE orders ADD COLUMN ticket_channel_id TEXT;
