-- Pre-identity sessions remain visible only in local single-user mode.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'local';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT 'local';
ALTER TABLE sessions ALTER COLUMN tenant_id DROP DEFAULT, ALTER COLUMN owner_id DROP DEFAULT;
CREATE UNIQUE INDEX IF NOT EXISTS session_owner_creation_key ON sessions(tenant_id,owner_id,creation_key);
DROP INDEX IF EXISTS session_creation_key;
CREATE INDEX IF NOT EXISTS session_owner_updated ON sessions(tenant_id,owner_id,updated DESC);
