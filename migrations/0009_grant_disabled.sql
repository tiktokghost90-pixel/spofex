-- 0009: allow pausing a grant (inactive) without revoking it
ALTER TABLE grants ADD COLUMN disabled INTEGER DEFAULT 0;
