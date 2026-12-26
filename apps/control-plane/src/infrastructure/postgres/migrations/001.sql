-- Prototype baseline. Never upgrade or discard incompatible session data implicitly.
DO $$
BEGIN
  IF to_regclass('sessions') IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid=to_regclass('sessions')
      AND conname='session_workspace_state_v1'
  ) THEN
    RAISE EXCEPTION 'Incompatible NaviPlane database. Use a new empty database and workspace volume. See docs/workspace.md';
  END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('run_files') AND attname='data' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Migrate inline artifacts offline first. See docs/development.md';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 creation_key uuid,
 title text NOT NULL,
 target jsonb,
 workspace_version uuid,
 harness_state jsonb,
 work_checkpoint uuid,
 updated timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT session_workspace_state_v1 CHECK (harness_state IS NULL OR workspace_version IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS session_owner_creation_key ON sessions(tenant_id,owner_id,creation_key);
CREATE INDEX IF NOT EXISTS session_owner_updated ON sessions(tenant_id,owner_id,updated DESC);

-- Management reservations serialize cloud operations with Run admission without
-- holding a database transaction open during remote provisioning or teardown.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sandbox jsonb;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sandbox_due timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sandbox_op uuid;
-- Retain an unconfirmed writer across cancellation, lease expiry and restart.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sandbox_writer uuid;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sandbox_until timestamptz;
-- Upgrade previously quarantined operations without assuming a remote stop.
UPDATE sessions SET sandbox=jsonb_set(sandbox,'{pending}',
  jsonb_build_object('action',sandbox->>'pending','token',coalesce(sandbox_op,gen_random_uuid()))),
  sandbox_op=NULL,sandbox_until=NULL,sandbox_due=clock_timestamp()
WHERE jsonb_typeof(sandbox->'pending')='string';
CREATE INDEX IF NOT EXISTS sandbox_due_idx ON sessions(sandbox_due) WHERE sandbox_due IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sandbox_binding ON sessions((sandbox->>'id'))
  WHERE sandbox->>'state' IN ('running','paused');

CREATE TABLE IF NOT EXISTS runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 "sessionId" uuid NOT NULL REFERENCES sessions(id),
 request_key uuid NOT NULL,
 text text NOT NULL,
 answer text NOT NULL DEFAULT '',
 thinking jsonb,
 usage jsonb,
 feedback text CHECK (feedback IN ('up','down')),
 files jsonb NOT NULL DEFAULT '[]',
 steps jsonb NOT NULL DEFAULT '[]',
 failure text,
 status text NOT NULL DEFAULT 'RUNNING' CHECK(status IN ('RUNNING','SUCCEEDED','CANCELLED','FAILED','INTERRUPTED')),
 sequence integer NOT NULL DEFAULT 0,
 started double precision NOT NULL DEFAULT extract(epoch from clock_timestamp())*1000,
 finished double precision,
 fence bigint NOT NULL DEFAULT 0,
 lease_until timestamptz,
 dispatched boolean NOT NULL DEFAULT false,
 "runtimeId" uuid,
 trace jsonb,
 context_handled boolean NOT NULL DEFAULT false,
 context jsonb,
 artifact jsonb,
 UNIQUE ("sessionId", request_key)
);
-- Capture the first parent and the last fenced Bash checkpoint together.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute
    WHERE attrelid='runs'::regclass AND attname='work_end' AND NOT attisdropped) THEN
    ALTER TABLE runs ADD COLUMN work_base uuid, ADD COLUMN work_start uuid,
      ADD COLUMN work_end uuid, ADD COLUMN "workChanges" boolean NOT NULL DEFAULT false;
  END IF;
END $$;
-- Older v1 runs have no recorded plan or steering. Avoid an exclusive table lock
-- on every control-plane restart once the column exists.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute
    WHERE attrelid='runs'::regclass AND attname='plan' AND NOT attisdropped) THEN
    ALTER TABLE runs ADD COLUMN plan jsonb NOT NULL DEFAULT '[]';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute
    WHERE attrelid='runs'::regclass AND attname='steering' AND NOT attisdropped) THEN
    ALTER TABLE runs ADD COLUMN steering jsonb NOT NULL DEFAULT '[]';
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs ("sessionId") WHERE status='RUNNING';
CREATE INDEX IF NOT EXISTS pending_runs ON runs(started,id) WHERE status='RUNNING' AND NOT dispatched;
CREATE INDEX IF NOT EXISTS session_turn_order ON runs ("sessionId",started,id);

CREATE TABLE IF NOT EXISTS run_events (
 run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 sequence integer NOT NULL CHECK (sequence >= 0),
 payload jsonb NOT NULL,
 PRIMARY KEY (run_id,sequence)
);

CREATE TABLE IF NOT EXISTS run_files (
 id uuid PRIMARY KEY,
 run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 name text NOT NULL,
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 5242880),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$')
);

-- Revision 1 is the immutable file recorded on the successful run.
CREATE TABLE IF NOT EXISTS html_revisions (
  original uuid NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 1),
  file_id uuid UNIQUE NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  PRIMARY KEY (original, version)
);

-- The immutable output files of the originating run are version 1.
CREATE TABLE IF NOT EXISTS project_revisions (
  original uuid NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 1),
  files jsonb NOT NULL CHECK (jsonb_typeof(files)='array'),
  PRIMARY KEY (original, version)
);

-- A decision and its optional new manifest are committed together under the session lock.
CREATE TABLE IF NOT EXISTS project_reviews (
  run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  version integer CHECK (version > 1)
);

-- Keep private execution columns out of both the log and the wire format.
CREATE OR REPLACE FUNCTION public_run_snapshot(r runs) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'artifact',r.artifact,'context',r.context,'trace',r.trace,'id',r.id,'sessionId',r."sessionId",'runtimeId',r."runtimeId",
    'text',r.text,'answer',r.answer,'thinking',r.thinking,
    'files',r.files,'steps',r.steps,'plan',r.plan,'steering',r.steering,'usage',r.usage,'feedback',r.feedback,
    'status',r.status,'failure',r.failure,'sequence',r.sequence,
    'workChanges',r."workChanges",'started',r.started,'finished',r.finished
  )
$$;

CREATE OR REPLACE FUNCTION persist_run_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event jsonb;
  previous_text text;
  current_text text;
BEGIN
  IF TG_OP='INSERT' THEN
    event=jsonb_build_object('type','run.created','run',public_run_snapshot(NEW));
  ELSIF NEW.sequence <> OLD.sequence+1 THEN
    RAISE EXCEPTION 'Non-contiguous Run sequence';
  ELSIF NEW.status <> OLD.status THEN
    event=jsonb_build_object('type','run.finished','run',public_run_snapshot(NEW));
  ELSIF NEW."runtimeId" IS DISTINCT FROM OLD."runtimeId" THEN
    event=jsonb_build_object('type','run.started','runtimeId',NEW."runtimeId");
  ELSIF NEW.steering IS DISTINCT FROM OLD.steering THEN
    event=jsonb_build_object('type','steering.updated','steering',NEW.steering);
    -- Wake the lease owner only on append. Never expose message text in NOTIFY.
    IF jsonb_array_length(NEW.steering)>jsonb_array_length(OLD.steering) THEN
      PERFORM pg_notify('navi_steering',NEW.id::text);
    END IF;
  ELSIF NEW.plan IS DISTINCT FROM OLD.plan THEN
    event=jsonb_build_object('type','plan.updated','plan',NEW.plan);
  ELSIF NEW.steps IS DISTINCT FROM OLD.steps THEN
    event=jsonb_build_object('type','tool.updated','steps',NEW.steps);
  ELSIF NEW.answer IS DISTINCT FROM OLD.answer THEN
    event=jsonb_build_object('type','message.delta','text',substr(NEW.answer,length(OLD.answer)+1));
  ELSIF NEW.thinking IS DISTINCT FROM OLD.thinking THEN
    previous_text=coalesce(OLD.thinking->>'text','');
    current_text=coalesce(NEW.thinking->>'text','');
    IF current_text <> previous_text THEN
      event=jsonb_build_object('type','thinking.delta','text',substr(current_text,length(previous_text)+1));
    ELSE
      event=jsonb_build_object('type','thinking.timing','durationMs',NEW.thinking->'durationMs');
    END IF;
  ELSE
    event=jsonb_build_object('type','run.snapshot','run',public_run_snapshot(NEW));
  END IF;
  INSERT INTO run_events VALUES(NEW.id,NEW.sequence,event);
  PERFORM pg_notify('navi_run_events',NEW.id::text);
  RETURN NULL;
END $$;

CREATE OR REPLACE TRIGGER run_event_written AFTER INSERT OR UPDATE OF sequence ON runs
  FOR EACH ROW EXECUTE FUNCTION persist_run_event();

CREATE TABLE IF NOT EXISTS disabled_skills (
 tenant_id text NOT NULL,
 owner_id text NOT NULL,
 version text NOT NULL CHECK (version ~ '^[a-f0-9]{64}$'),
 PRIMARY KEY (tenant_id,owner_id,version)
);
