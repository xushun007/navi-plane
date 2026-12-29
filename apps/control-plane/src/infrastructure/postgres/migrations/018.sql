-- A structural link only. Parentage does not grant access or schedule work.
ALTER TABLE tasks ADD COLUMN parent_id uuid REFERENCES tasks(id) CHECK (parent_id <> id);
CREATE INDEX task_children ON tasks(parent_id,created_at,id) WHERE parent_id IS NOT NULL;
