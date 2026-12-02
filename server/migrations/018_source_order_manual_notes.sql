ALTER TABLE source_orders
  ADD COLUMN manual_notes text NOT NULL DEFAULT ''
  CHECK (char_length(manual_notes) <= 2000);
