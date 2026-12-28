CREATE TABLE workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 target jsonb NOT NULL CHECK (target ? 'cloud'),
 session_id uuid UNIQUE REFERENCES sessions(id) ON DELETE RESTRICT,
 status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
 git jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workspace_owner ON workspaces(tenant_id,owner_id,created_at DESC);

-- Keep existing file namespaces and checkpoint pointers untouched.
INSERT INTO workspaces(tenant_id,owner_id,target,session_id)
 SELECT tenant_id,owner_id,target,id FROM sessions
 WHERE target ? 'cloud' AND (target @> '{"sandbox":true}' OR target->'agent'->'tools' ? 'bash');
