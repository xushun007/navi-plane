-- Keep private execution columns out of both the log and the wire format.
CREATE OR REPLACE FUNCTION public_run_snapshot(r runs) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id',r.id,'sessionId',r."sessionId",'runtimeId',r."runtimeId",
    'text',r.text,'answer',r.answer,'thinking',r.thinking,
    'files',r.files,'steps',r.steps,'usage',r.usage,'feedback',r.feedback,
    'status',r.status,'failure',r.failure,'sequence',r.sequence,
    'started',r.started,'finished',r.finished
  )
$$;

DO $$
BEGIN
  IF to_regclass('run_events') IS NULL THEN
    LOCK TABLE runs IN SHARE ROW EXCLUSIVE MODE;
    CREATE TABLE run_events (
      run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      sequence integer NOT NULL CHECK (sequence >= 0),
      payload jsonb NOT NULL,
      PRIMARY KEY (run_id,sequence)
    );
    -- Historical deltas cannot be reconstructed from a snapshot.
    INSERT INTO run_events SELECT id,sequence,
      jsonb_build_object('type','run.snapshot','run',public_run_snapshot(r))
      FROM runs r;
  END IF;
END $$;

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
