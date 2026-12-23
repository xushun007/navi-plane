ALTER TABLE sessions ADD COLUMN IF NOT EXISTS creation_key uuid;
CREATE UNIQUE INDEX IF NOT EXISTS session_creation_key ON sessions(creation_key);
