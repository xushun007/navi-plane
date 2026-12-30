-- Bind maintenance to a specific Agent Server process. Never inherit a
-- decision by endpoint or slot after a replacement.
CREATE TABLE runtime_admission (
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 runtime_id uuid NOT NULL,
 revision uuid NOT NULL DEFAULT gen_random_uuid(),
 paused boolean NOT NULL,
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX runtime_admission_latest ON runtime_admission(runtime_id,sequence DESC);
