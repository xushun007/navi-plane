-- A reservation belongs to exactly one dispatch. Settlement is derived from
-- its fenced result so crashes and retries cannot duplicate ledger entries.
ALTER TABLE runs ADD COLUMN quota_day date,
  ADD COLUMN token_reservation integer,
  ADD CONSTRAINT valid_reservation CHECK (
    (quota_day IS NULL AND token_reservation IS NULL) OR
    (quota_day IS NOT NULL AND token_reservation IS NOT NULL AND token_reservation > 0 AND dispatched)
  );
CREATE INDEX runs_quota_day ON runs (quota_day,"sessionId") WHERE quota_day IS NOT NULL;

CREATE VIEW run_token_charges AS
SELECT id,tenant_id,owner_id,quota_day,token_reservation,
  CASE WHEN released THEN 0
       WHEN settled THEN actual
       ELSE greatest(token_reservation,observed) END AS charged,
  CASE WHEN released THEN 'released' WHEN settled THEN 'settled'
       WHEN status='RUNNING' THEN 'reserved' ELSE 'unconfirmed' END AS state
FROM (
  SELECT r.id,s.tenant_id,s.owner_id,r.quota_day,r.token_reservation,r.status,
    r.failure='not_started' AND r.status='FAILED' AS released,
    r.status='SUCCEEDED' AND counts.complete AS settled, counts.actual,counts.observed
  FROM runs r JOIN sessions s ON s.id=r."sessionId"
  CROSS JOIN LATERAL (
    SELECT bool_and(final IS NOT NULL AND final >= progress) AS complete,
      sum(final) AS actual, sum(greatest(final,progress)) AS observed
    FROM (
      SELECT (r.usage->>k)::numeric AS final,
        coalesce((r.context->'modelProgress'->>k)::numeric,0) AS progress
      FROM unnest(ARRAY['input','output','read','write']) k
    ) components
  ) counts
  WHERE r.quota_day IS NOT NULL
) charges;
