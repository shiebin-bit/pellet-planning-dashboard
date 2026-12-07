ALTER TABLE inventory_orders
  ADD COLUMN IF NOT EXISTS use_existing_stock boolean NOT NULL DEFAULT true;
