-- The first runs identify both children even after later turns or archival.
CREATE TABLE workspace_pairs (
 source_id uuid NOT NULL REFERENCES workspaces(id),
 request_key uuid NOT NULL,
 run_a uuid NOT NULL UNIQUE REFERENCES runs(id),
 run_b uuid NOT NULL UNIQUE REFERENCES runs(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (source_id, request_key),
 CHECK (run_a <> run_b)
);
CREATE INDEX workspace_pairs_recent ON workspace_pairs(source_id, created_at DESC);
