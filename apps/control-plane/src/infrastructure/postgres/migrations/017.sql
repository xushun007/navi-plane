-- Assignment never transfers human ownership. Snapshots contain public AgentTarget data only.
CREATE TABLE task_assignments (
 task_id uuid NOT NULL REFERENCES tasks(id),
 revision integer NOT NULL CHECK (revision >= 0),
 target jsonb CHECK (target IS NULL OR (target ? 'agent' AND target ? 'ref')),
 assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (task_id,revision)
);
