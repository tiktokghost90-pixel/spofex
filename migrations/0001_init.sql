CREATE TABLE plans (product TEXT, months INTEGER, price_cents INTEGER NOT NULL CHECK (price_cents > 0), PRIMARY KEY (product, months));
CREATE TABLE orders (token TEXT PRIMARY KEY, product TEXT NOT NULL, months INTEGER NOT NULL, price_cents INTEGER NOT NULL, discord TEXT NOT NULL,
  method TEXT NOT NULL, txid TEXT NOT NULL UNIQUE, proof TEXT NOT NULL, ip TEXT, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
CREATE TABLE codes (id INTEGER PRIMARY KEY, product TEXT NOT NULL, months INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, order_token TEXT UNIQUE);
