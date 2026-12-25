-- A decision and its optional new manifest are committed together under the session lock.
CREATE TABLE IF NOT EXISTS project_reviews (
  run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  version integer CHECK (version > 1)
);
