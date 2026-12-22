CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT NOT NULL, about TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1);
INSERT INTO settings (key, value) VALUES ('discord_invite', '');
INSERT INTO settings (key, value) VALUES ('accent_color', '#8b7cff');
INSERT INTO settings (key, value) VALUES ('binance_enabled', '1');
INSERT INTO settings (key, value) VALUES ('usdt_enabled', '1');
INSERT INTO settings (key, value) VALUES ('other_payment_label', 'Other payment');
