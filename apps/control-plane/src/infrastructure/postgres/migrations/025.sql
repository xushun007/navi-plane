-- The current session owns the write lease. Membership survives a switch.
ALTER TABLE workspaces ADD COLUMN storage_key uuid UNIQUE;
ALTER TABLE sessions ADD COLUMN workspace_id uuid REFERENCES workspaces(id),
 ADD COLUMN transcript_version uuid;
UPDATE workspaces SET storage_key=session_id WHERE session_id IS NOT NULL;
UPDATE sessions s SET workspace_id=w.id FROM workspaces w WHERE w.session_id=s.id;
CREATE INDEX sessions_workspace ON sessions(workspace_id) WHERE workspace_id IS NOT NULL;
CREATE TABLE workspace_switches (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 request_id uuid NOT NULL,
 previous_id uuid NOT NULL REFERENCES sessions(id),
 next_id uuid NOT NULL REFERENCES sessions(id),
 created boolean NOT NULL,
 PRIMARY KEY(workspace_id,request_id)
);
