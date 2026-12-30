-- Only a fenced execution event can identify a Run's sandbox. A session's
-- current binding cannot reconstruct historical observations.
ALTER TABLE runs ADD COLUMN observed_sandbox_id text;
