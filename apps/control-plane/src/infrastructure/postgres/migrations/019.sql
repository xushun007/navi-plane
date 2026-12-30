-- Serialize cursor allocation per owner until commit. A sequence/serial alone
-- permits a later transaction to commit first and strand an earlier event.
CREATE TABLE task_event_heads (
 tenant_id text NOT NULL, owner_id text NOT NULL, sequence bigint NOT NULL,
 PRIMARY KEY(tenant_id,owner_id)
);
CREATE TABLE task_events (
 tenant_id text NOT NULL, owner_id text NOT NULL, sequence bigint NOT NULL,
 task_id uuid NOT NULL, revision int NOT NULL, stage int NOT NULL,
 kind text NOT NULL, run_id uuid, run_status text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,owner_id,sequence)
);

CREATE FUNCTION publish_task_event(t tasks, kind text, attempt uuid DEFAULT NULL, outcome text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE cursor_id bigint;
BEGIN
 INSERT INTO task_event_heads VALUES(t.tenant_id,t.owner_id,1)
 ON CONFLICT(tenant_id,owner_id) DO UPDATE SET sequence=task_event_heads.sequence+1
 RETURNING sequence INTO cursor_id;
 INSERT INTO task_events(tenant_id,owner_id,sequence,task_id,revision,stage,kind,run_id,run_status)
 VALUES(t.tenant_id,t.owner_id,cursor_id,t.id,t.revision,t.stage,kind,attempt,outcome);
 PERFORM pg_notify('navi_task_events',json_build_array(t.tenant_id,t.owner_id)::text);
END $$;

-- Creation retries update the existing row. Action retries reuse their receipt.
CREATE FUNCTION task_created_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM publish_task_event(NEW,'task.created');
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER task_created AFTER INSERT ON tasks
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION task_created_event();

CREATE FUNCTION task_action_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tasks; action text := NEW.request->>'action'; attempt uuid; kind text;
BEGIN
 SELECT * INTO STRICT t FROM tasks WHERE id=NEW.task_id;
 IF action='run' THEN
   SELECT run_id INTO STRICT attempt FROM task_runs WHERE task_id=t.id ORDER BY ordinal DESC LIMIT 1;
 ELSIF action='advise' THEN
   SELECT run_id INTO STRICT attempt FROM task_advice WHERE task_id=t.id AND revision=t.revision;
 ELSE
   attempt := (NEW.request->>'runId')::uuid;
 END IF;
 kind := CASE action
   WHEN 'run' THEN 'task.started'
   WHEN 'accept' THEN CASE WHEN t.due_at IS NULL THEN 'task.delivered' ELSE 'task.advanced' END
   WHEN 'reject' THEN 'task.changes_requested'
   WHEN 'cancel' THEN 'task.cancelled'
   WHEN 'advise' THEN 'task.advice_started'
   ELSE 'task.updated' END;
 PERFORM publish_task_event(t,kind,attempt);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER task_action AFTER INSERT ON task_receipts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION task_action_event();

-- Completion, cancellation and lease recovery can all finish a Run without
-- changing Task revision. Ignore ordinary chat, including in a bound session.
CREATE FUNCTION task_run_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tasks; kind text;
BEGIN
 SELECT tasks.* INTO t FROM tasks JOIN task_runs a ON tasks.id=a.task_id WHERE a.run_id=NEW.id;
 IF FOUND THEN
   kind := CASE WHEN NEW.status<>'SUCCEEDED' THEN 'task.blocked'
                WHEN t.check_run=NEW.id THEN 'task.checking' ELSE 'task.review' END;
 ELSE
   SELECT tasks.* INTO t FROM tasks JOIN task_advice a ON tasks.id=a.task_id WHERE a.run_id=NEW.id;
   IF NOT FOUND THEN RETURN NULL; END IF;
   kind := 'task.advice_finished';
 END IF;
 PERFORM publish_task_event(t,kind,NEW.id,NEW.status);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER task_run_finished AFTER UPDATE ON runs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (OLD.status='RUNNING' AND NEW.status<>'RUNNING') EXECUTE FUNCTION task_run_event();
