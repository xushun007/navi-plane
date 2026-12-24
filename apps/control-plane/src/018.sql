-- The immutable output files of the originating run are version 1.
CREATE TABLE IF NOT EXISTS project_revisions (
  original uuid NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 1),
  files jsonb NOT NULL CHECK (jsonb_typeof(files)='array'),
  PRIMARY KEY (original, version)
);
