ALTER TABLE tasks
 ADD COLUMN stage int NOT NULL DEFAULT 1 CHECK(stage > 0),
 ADD COLUMN due_at timestamptz,
 ADD COLUMN dispatch_error text,
 ADD COLUMN check_run uuid REFERENCES task_runs(run_id);
CREATE INDEX tasks_due ON tasks(due_at) WHERE due_at IS NOT NULL;
CREATE INDEX tasks_check ON tasks(check_run) WHERE check_run IS NOT NULL;
ALTER TABLE task_runs
 ADD COLUMN stage int NOT NULL DEFAULT 1 CHECK(stage > 0),
 ADD COLUMN scheduled boolean NOT NULL DEFAULT false,
 ADD COLUMN verification text CHECK(verification IN ('matched','mismatch'));
