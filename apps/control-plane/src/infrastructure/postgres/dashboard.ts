import { type DashboardHours, type Identity, timingKeys } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible } from "./guards.ts";
import { probing, resources } from "./queue.ts";
import { sandboxSnapshot } from "./sandbox.ts";

// One snapshot for live slots, durations and the chart. Only aggregate completed
// Runs in the window. Never project prompts, tool output or raw failure strings.
export async function dashboardMetrics(actor: Identity, hours: DashboardHours) {
  const buckets = { "1": 12, "24": 24, "168": 28 }[hours];
  const span = Number(hours) * 3600000;
  const [data] = await db.execute(sql`WITH bounds AS (
   SELECT floor(extract(epoch FROM statement_timestamp())*1000)::float8 AS stamp
 ), completed AS (
   SELECT r.id,r."sessionId",r.started,r.finished,r.status,r.context,
     floor((r.finished-(stamp-${span}))/${span / buckets})::int AS bucket,
     CASE WHEN r.failure IN ('idle_timeout','total_timeout') THEN 'timeout'
          WHEN r.failure IN ('unavailable','not_started') THEN 'runtime'
          WHEN r.failure IN ('workspace_unavailable','workspace_invalid','workspace_missing') THEN 'workspace'
          WHEN r.failure IN ('model','model_unavailable','model_auth','model_rate_limit','model_billing','model_request') THEN 'model'
          ELSE 'other' END AS reason,
     (r.usage->>'input')::bigint+(r.usage->>'output')::bigint+
     (r.usage->>'read')::bigint+(r.usage->>'write')::bigint AS tokens
   FROM runs r JOIN sessions s ON s.id=r."sessionId" CROSS JOIN bounds
   WHERE ${visible(actor)} AND r.status<>'RUNNING' AND r.finished>=stamp-${span} AND r.finished<stamp
 ), phases AS (
   SELECT key,count(*)::int AS samples,
     round(percentile_cont(0.5) WITHIN GROUP (ORDER BY (context->>key)::float8)) AS "p50Ms",
     round(percentile_cont(0.95) WITHIN GROUP (ORDER BY (context->>key)::float8)) AS "p95Ms"
   FROM completed CROSS JOIN unnest(ARRAY[${sql.join(
     timingKeys.map((k) => sql`${k}`),
     sql`,`,
   )}]::text[]) AS keys(key)
   WHERE status='SUCCEEDED' AND jsonb_typeof(context->key)='number'
   GROUP BY key
 ), histogram AS (
   SELECT bucket,count(*) FILTER(WHERE status='SUCCEEDED') AS succeeded,
     count(*) FILTER(WHERE status='FAILED') AS failed,
     count(*) FILTER(WHERE status='INTERRUPTED') AS interrupted,
     count(*) FILTER(WHERE status='CANCELLED') AS cancelled
   FROM generate_series(0,${buckets - 1}::int) slots(bucket)
   LEFT JOIN completed USING(bucket) GROUP BY bucket
 ), recent AS (
   SELECT id,"sessionId",started,finished,status,reason FROM completed
   WHERE status IN ('FAILED','INTERRUPTED') ORDER BY finished DESC,id LIMIT 10
 ), problems AS (
   SELECT p.*,r."runtimeId",r.trace->>'id' AS "traceId",
     r.observed_sandbox_id AS "observedSandboxId",
     CASE WHEN s.sandbox IS NOT NULL THEN jsonb_build_object(
       'id',s.sandbox->>'id',
       'state',CASE WHEN s.sandbox->'pending' IS NOT NULL THEN 'unknown' ELSE s.sandbox->>'state' END
     ) END AS "sessionSandbox"
   FROM recent p JOIN runs r ON r.id=p.id JOIN sessions s ON s.id=p."sessionId"
   WHERE ${visible(actor)}
 ), live AS (
   SELECT r.id,r."sessionId",r.started,CASE WHEN r.dispatched THEN 'active'
     WHEN ${probing} THEN 'preparing' ELSE 'queued' END AS phase
   FROM runs r JOIN sessions s ON s.id=r."sessionId"
   WHERE ${visible(actor)} AND r.status='RUNNING' ORDER BY started,r.id LIMIT 10
 )
 SELECT stamp AS at,to_jsonb(q) AS resources,
   coalesce((SELECT jsonb_agg(phases ORDER BY key) FROM phases),'[]') AS "phaseTimings",
   (${sandboxSnapshot(actor)}) AS sandboxes,
   (SELECT jsonb_agg(h ORDER BY bucket) FROM histogram h) AS buckets,
   (SELECT round(percentile_cont(0.95) WITHIN GROUP (ORDER BY greatest(0,finished-started)))
      FROM completed WHERE status='SUCCEEDED') AS "p95Ms",
   (SELECT coalesce(sum(tokens),0)::float8 FROM completed) AS tokens,
   (SELECT count(tokens)::int FROM completed) AS metered,
   coalesce((SELECT jsonb_agg(p ORDER BY finished DESC,id) FROM problems p),'[]') AS incidents,
   coalesce((SELECT jsonb_agg(l ORDER BY started,id) FROM live l),'[]') AS live
 FROM bounds CROSS JOIN (${resources(actor)}) q`);
  return data;
}
