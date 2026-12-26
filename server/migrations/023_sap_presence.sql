-- Observed file presence is independent of the retained order and manual status.
ALTER TABLE source_orders ADD COLUMN IF NOT EXISTS sap_presence jsonb;
