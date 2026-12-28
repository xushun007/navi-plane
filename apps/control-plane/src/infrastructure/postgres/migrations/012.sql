-- Keep the original creation request immutable for idempotency.
ALTER TABLE tasks ADD COLUMN active_plan jsonb;
CREATE TABLE task_advice (
 task_id uuid NOT NULL REFERENCES tasks(id),
 revision int NOT NULL,
 run_id uuid NOT NULL UNIQUE REFERENCES runs(id),
 purpose text NOT NULL CHECK(purpose IN ('plan','assess')),
 subject uuid REFERENCES task_runs(run_id),
 applied_plan jsonb,
 PRIMARY KEY(task_id,revision)
);
