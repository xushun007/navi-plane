-- Legacy rows retain their original pointers until the next fenced publication.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS workspace_version uuid;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS harness_state jsonb;
