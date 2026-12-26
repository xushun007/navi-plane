-- The event namespace is independent of interactive request keys.
ALTER TABLE runs ADD COLUMN event_owner jsonb, ADD COLUMN origin jsonb,
  ADD CONSTRAINT event_owner_required CHECK ((origin IS NULL) = (event_owner IS NULL));
CREATE UNIQUE INDEX run_event_identity ON runs(event_owner, origin) WHERE origin IS NOT NULL;

-- Keep private execution columns out of both the log and the wire format.
CREATE OR REPLACE FUNCTION public_run_snapshot(r runs) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'artifact',r.artifact,'context',r.context,'trace',r.trace,'id',r.id,'sessionId',r."sessionId",'runtimeId',r."runtimeId",
    'origin',r.origin,'text',r.text,'answer',r.answer,'thinking',r.thinking,
    'files',r.files,'steps',r.steps,'plan',r.plan,'steering',r.steering,'usage',r.usage,'feedback',r.feedback,
    'status',r.status,'failure',r.failure,'sequence',r.sequence,
    'workChanges',r."workChanges",'started',r.started,'finished',r.finished
  )
$$;
