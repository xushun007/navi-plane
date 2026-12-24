-- Legacy unsuccessful turns were never published to a successful SDK transcript.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS context_handled boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS session_turn_order ON runs ("sessionId",started,id);
