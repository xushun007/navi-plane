-- Explicit business tasks only. Historical and ordinary Runs acquire no implicit links.
CREATE TABLE tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id text NOT NULL, owner_id text NOT NULL,
 creation_key uuid NOT NULL, spec jsonb NOT NULL,
 session_id uuid REFERENCES sessions(id),
 revision int NOT NULL DEFAULT 0,
 cancellation text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id, owner_id, creation_key)
);
CREATE INDEX tasks_by_owner ON tasks(tenant_id,owner_id,created_at DESC,id DESC);

CREATE TABLE task_runs (
 task_id uuid NOT NULL REFERENCES tasks(id),
 ordinal int NOT NULL,
 run_id uuid NOT NULL UNIQUE REFERENCES runs(id),
 instruction text NOT NULL,
 decision text CHECK(decision IN ('accept','reject')),
 note text, reviewed_at timestamptz,
 PRIMARY KEY(task_id,ordinal)
);

CREATE TABLE task_receipts (
 task_id uuid NOT NULL REFERENCES tasks(id),
 request_key uuid NOT NULL, request jsonb NOT NULL,
 PRIMARY KEY(task_id,request_key)
);
