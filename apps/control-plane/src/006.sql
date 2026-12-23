DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='runs'::regclass AND attname='fence' AND NOT attisdropped) THEN
    ALTER TABLE runs DROP CONSTRAINT runs_status_check,
      ADD CONSTRAINT runs_status_check CHECK(status IN ('RUNNING','SUCCEEDED','CANCELLED','FAILED','INTERRUPTED')),
      ADD COLUMN fence bigint NOT NULL DEFAULT 0,
      ADD COLUMN lease_until timestamptz,
      ADD COLUMN dispatched boolean NOT NULL DEFAULT false;
    -- Legacy runs may already have reached the model.
    UPDATE runs SET dispatched=true, lease_until='-infinity' WHERE status='RUNNING';
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS pending_runs ON runs(started,id) WHERE status='RUNNING' AND NOT dispatched;
