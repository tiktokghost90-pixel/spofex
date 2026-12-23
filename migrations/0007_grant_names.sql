-- 0007: snapshot product/plan names on grants so history survives deletes
ALTER TABLE grants ADD COLUMN product_name TEXT;
ALTER TABLE grants ADD COLUMN plan_label TEXT;
