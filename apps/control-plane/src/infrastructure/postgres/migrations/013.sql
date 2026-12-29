-- Audit the exact outputs selected for review without duplicating their contents.
ALTER TABLE task_advice ADD COLUMN evidence jsonb NOT NULL DEFAULT '[]'::jsonb
 CHECK (jsonb_typeof(evidence)='array' AND (purpose='assess' OR evidence='[]'::jsonb));
