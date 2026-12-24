ALTER TABLE sessions ADD COLUMN IF NOT EXISTS creation_key uuid;
-- The startup migration loop replays this file. 011 owns the scoped unique index.
