CREATE TABLE tool_decisions (
  run_id uuid REFERENCES runs(id) ON DELETE CASCADE,
  step_id uuid NOT NULL,
  allowed boolean NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(run_id,step_id)
);
