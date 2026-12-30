CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL,
  owner_id text NOT NULL,
  creation_key uuid NOT NULL,
  creation_hash text NOT NULL,
  body jsonb NOT NULL,
  UNIQUE (tenant_id,owner_id,creation_key),
  UNIQUE (tenant_id,owner_id,id)
);

ALTER TABLE sessions ADD COLUMN project_id uuid,
  ADD FOREIGN KEY (tenant_id,owner_id,project_id) REFERENCES projects(tenant_id,owner_id,id);

-- Retain the accepted context even if the project changes while waiting for a worker.
ALTER TABLE runs ADD COLUMN project_context jsonb;
