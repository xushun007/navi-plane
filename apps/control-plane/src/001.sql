CREATE TABLE IF NOT EXISTS sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 title text NOT NULL,
 updated timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 "sessionId" uuid NOT NULL REFERENCES sessions(id),
 request_key uuid NOT NULL,
 text text NOT NULL,
 answer text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'RUNNING' CHECK(status IN ('RUNNING','SUCCEEDED','CANCELLED','FAILED')),
 sequence integer NOT NULL DEFAULT 0,
 started double precision NOT NULL DEFAULT extract(epoch from clock_timestamp())*1000,
 finished double precision,
 UNIQUE ("sessionId", request_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs ("sessionId") WHERE status='RUNNING';
