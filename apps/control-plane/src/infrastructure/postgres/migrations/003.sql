-- NULL means no thinking event was observed. Only the response text and duration are retained.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS thinking jsonb;
