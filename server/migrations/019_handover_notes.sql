ALTER TABLE workspace ADD COLUMN previous_handover_backup jsonb;

CREATE TABLE handover_notes (
  id text PRIMARY KEY,
  workspace_id smallint NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  shift_date date NOT NULL,
  category text NOT NULL CHECK (category IN ('unfinished', 'machine', 'reminder')),
  note text NOT NULL CHECK (char_length(btrim(note)) > 0 AND char_length(note) <= 2000),
  line_id text CHECK (line_id IN ('PM1', 'PM2', 'PM3', 'PM4')),
  job_id text,
  source_order_id text,
  job_label_snapshot text CHECK (job_label_snapshot IS NULL OR char_length(job_label_snapshot) <= 500),
  order_label_snapshot text CHECK (order_label_snapshot IS NULL OR char_length(order_label_snapshot) <= 500),
  created_at timestamptz NOT NULL,
  created_by_user_id uuid REFERENCES auth_users(id) ON DELETE SET NULL,
  created_by_username text NOT NULL CHECK (char_length(created_by_username) BETWEEN 1 AND 200),
  resolved_at timestamptz,
  resolved_by_user_id uuid REFERENCES auth_users(id) ON DELETE SET NULL,
  resolved_by_username text,
  CHECK ((resolved_at IS NULL) = (resolved_by_username IS NULL)),
  CHECK (resolved_by_username IS NULL OR char_length(resolved_by_username) BETWEEN 1 AND 200)
);

CREATE INDEX handover_notes_date_status_idx ON handover_notes (workspace_id, shift_date DESC, resolved_at);
CREATE INDEX handover_notes_line_idx ON handover_notes (workspace_id, line_id) WHERE line_id IS NOT NULL;
CREATE INDEX handover_notes_job_idx ON handover_notes (workspace_id, job_id) WHERE job_id IS NOT NULL;
CREATE INDEX handover_notes_order_idx ON handover_notes (workspace_id, source_order_id) WHERE source_order_id IS NOT NULL;
