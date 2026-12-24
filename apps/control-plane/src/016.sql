ALTER TABLE runs ADD COLUMN IF NOT EXISTS artifact jsonb;
-- Keep private execution columns out of both the log and the wire format.
CREATE OR REPLACE FUNCTION public_run_snapshot(r runs) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'artifact',r.artifact,'context',r.context,'trace',r.trace,'id',r.id,'sessionId',r."sessionId",'runtimeId',r."runtimeId",
    'text',r.text,'answer',r.answer,'thinking',r.thinking,
    'files',r.files,'steps',r.steps,'usage',r.usage,'feedback',r.feedback,
    'status',r.status,'failure',r.failure,'sequence',r.sequence,
    'started',r.started,'finished',r.finished
  )
$$;
