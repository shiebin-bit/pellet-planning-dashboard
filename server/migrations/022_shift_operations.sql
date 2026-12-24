CREATE TABLE planning_versions (
  workspace_id smallint NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  plan_date date NOT NULL,
  revision bigint NOT NULL,
  saved_at timestamptz NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  cards jsonb NOT NULL,
  PRIMARY KEY (workspace_id,plan_date,revision)
);

CREATE TABLE shift_transfers (
  id text PRIMARY KEY,
  workspace_id smallint NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  shift_date date NOT NULL,
  submitted_at timestamptz NOT NULL,
  submitted_by text NOT NULL,
  items jsonb NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by text,
  CHECK ((acknowledged_at IS NULL)=(acknowledged_by IS NULL))
);
CREATE UNIQUE INDEX open_transfer ON shift_transfers(workspace_id,shift_date) WHERE acknowledged_at IS NULL;
