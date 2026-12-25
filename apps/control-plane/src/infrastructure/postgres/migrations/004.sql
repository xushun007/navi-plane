ALTER TABLE runs ADD COLUMN IF NOT EXISTS usage jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS feedback text CHECK (feedback IN ('up','down'));
