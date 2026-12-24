-- Revision 1 is the immutable file recorded on the successful run.
CREATE TABLE IF NOT EXISTS html_revisions (
  original uuid NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 1),
  file_id uuid UNIQUE NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  PRIMARY KEY (original, version)
);
