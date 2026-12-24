-- Pre-snapshot sessions still read the original workspace until their first fenced success.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS versioned_workspace boolean NOT NULL DEFAULT false;
