-- A later manual decision must preserve why automatic verification did not run.
ALTER TABLE task_runs ADD COLUMN verification_owner_disabled_at timestamptz
 CHECK (verification_owner_disabled_at IS NULL OR verification IS NULL);
