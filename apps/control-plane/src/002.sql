-- A null target identifies legacy and new fake sessions.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS target jsonb;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sdk_id uuid;
