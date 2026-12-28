-- Preserve the last confirmed authority even after compute has been released.
-- Existing directories stay in their original Session namespace.
ALTER TABLE workspaces ADD COLUMN storage_scope text
  CHECK (storage_scope ~ '^[a-f0-9]{64}$');

UPDATE workspaces w SET storage_scope=s.sandbox->>'sandboxScope'
FROM sessions s WHERE w.session_id=s.id AND w.target->'cloud'->>'storage'='agenticfs'
  AND s.sandbox->>'sandboxScope' IS NOT NULL;
