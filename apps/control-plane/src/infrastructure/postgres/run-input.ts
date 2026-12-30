import { answerPreview, contextWindow, execution } from "@navi/protocol/internal";
import { externalHarness, run, session } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { executionSources } from "../../domain/sources.ts";
import { download, htmlHistory, projectChain } from "./artifact-queries.ts";
import { disabledSkills } from "./capabilities.ts";
import { client, db } from "./database.ts";
import { type Lease, owned } from "./guards.ts";
import { invocation } from "./skills.ts";

// Reserve three code points for the explicit omission marker.
const previewSide = Math.floor((answerPreview - 3) / 2);
const compactSide = Math.floor((512 - 3) / 2);

// Keep the first turn and the newest turns in both windows. Gaps in old
// sessions may precede many successful SDK forks. Never select private reasoning.
async function contextFor(sessionId: string) {
  const rows = await client`WITH prior AS (
    SELECT id,started,status <> 'SUCCEEDED' AND NOT context_handled AS gap
    FROM runs WHERE "sessionId"=${sessionId} AND status <> 'RUNNING'
  ), numbered AS (
    SELECT id,gap,row_number() OVER w AS turn,count(*) FILTER (WHERE gap) OVER w AS gap_number,
      count(*) OVER () AS total,count(*) FILTER (WHERE gap) OVER () AS gaps
    FROM prior WINDOW w AS (ORDER BY started,id)
  )
  SELECT n.total::int,n.gaps::int,n.turn::int,n.gap,r.status,r.text,r.failure,r.plan,
    (SELECT coalesce(jsonb_agg(item->>'text' ORDER BY ord),'[]'::jsonb)
       FROM jsonb_array_elements(r.steering) WITH ORDINALITY AS entries(item,ord)
       WHERE item->>'status'='applied') AS "appliedSteering",
    CASE WHEN r.finished IS NOT NULL THEN greatest(0,r.finished-r.started) END AS "durationMs",
    (SELECT count(*)::int FROM jsonb_array_elements(r.files) f WHERE f->>'kind'='output') AS "publishedFiles",
    (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
       'tool',s->'tool','status',s->'status','exitCode',s->'exitCode')) ORDER BY ord),'[]'::jsonb)
       FROM jsonb_array_elements(r.steps) WITH ORDINALITY AS entries(s,ord)) AS "executionSteps",
    CASE WHEN r.status='SUCCEEDED' THEN
      CASE WHEN length(r.answer)<=${answerPreview} THEN r.answer
        ELSE left(r.answer,preview.side)||'[…]'||right(r.answer,preview.side) END
    END AS answer,
    r.status='SUCCEEDED' AND length(r.answer)>${answerPreview} AS truncated
  FROM numbered n JOIN runs r ON r.id=n.id
  -- Preserve the opening and recent answers at full preview size. Only shorten
  -- already truncated, older replies when rebuilding a long conversation.
  CROSS JOIN LATERAL (SELECT CASE WHEN n.total>${contextWindow} AND n.turn>1 AND n.turn<=n.total-2
    THEN ${compactSide}::int ELSE ${previewSide}::int END AS side) preview
  WHERE n.turn=1 OR n.turn>n.total-${contextWindow - 1}
     OR (n.gap AND (n.gap_number=1 OR n.gap_number>n.gaps-${contextWindow - 1}))
  ORDER BY n.turn`;
  return { total: rows[0]?.total ?? 0, gaps: rows[0]?.gaps ?? 0, turns: rows };
}

export async function loadInput(lease: Lease, onHistoryRead?: (ms: number) => void) {
  const [row] = await db.execute(sql`SELECT r.*,
 CASE WHEN s.target->>'harness'=${externalHarness} THEN (
 SELECT jsonb_strip_nulls(jsonb_build_object('taskId',t.id,'stage',tr.stage,'inputVersion',t.spec->>'inputVersion',
 'resultSchema',CASE WHEN tr.stage=coalesce(jsonb_array_length(coalesce(t.active_plan,t.spec->'stages')),1) THEN t.spec->'resultSchema' END))
 FROM task_runs tr JOIN tasks t ON t.id=tr.task_id
 WHERE tr.run_id=r.id AND t.session_id=s.id AND t.tenant_id=s.tenant_id AND t.owner_id=s.owner_id
 ) END AS external_task,
 (SELECT jsonb_build_object('repo' ,t.spec->>'inputRepository','commit',t.spec->>'inputVersion')
  FROM task_runs tr JOIN tasks t ON t.id=tr.task_id
  WHERE tr.run_id=r.id AND t.session_id=s.id AND t.tenant_id=s.tenant_id AND t.owner_id=s.owner_id
  AND t.spec ? 'inputRepository') AS pinned_source,(SELECT git FROM workspaces WHERE session_id=s.id) AS workspace_git,
 CASE WHEN s.target->'cloud'->>'storage'='agenticfs' THEN
 COALESCE((SELECT storage_scope FROM workspaces WHERE session_id=s.id),s.sandbox->>'sandboxScope') END AS storage_scope,s.target,s.personal_skills,s.transcript_version,(SELECT storage_key FROM workspaces WHERE session_id=s.id) AS workspace_key,s.workspace_version,s.harness_state,
 CASE WHEN s.target->'cloud'->>'workRoot' IS DISTINCT FROM 'volume' THEN s.work_checkpoint END AS work_checkpoint,
 CASE WHEN s.sandbox->>'state' IN ('running','paused') THEN s.sandbox->>'id' END AS sandbox_id,s.sandbox->>'sandboxScope' AS sandbox_scope,s.tenant_id,s.owner_id FROM
 (SELECT * FROM runs WHERE ${owned(lease)} AND NOT dispatched) r
 JOIN sessions s ON s.id=r."sessionId"`);
  if (!row) return;
  const data = run.parse(row);
  const actor = { tenantId: String(row.tenant_id), ownerId: String(row.owner_id) };
  const sources = await executionSources(data, {
    download: (id) => download(actor, data.sessionId, id),
    async project(fileId, version) {
      const chain = await db.transaction((tx) => projectChain(tx, actor, data.sessionId, fileId));
      return chain?.history[version - 1];
    },
    async htmlHead(fileId) {
      const chain = await htmlHistory(db, actor, data.sessionId, fileId);
      return chain?.files.at(-1);
    },
  });
  const selected = session.shape.target.parse(row.target);
  const skills = (selected?.agent ?? selected?.extensions)?.skills;
  const blocked = skills?.length || row.personal_skills ? await disabledSkills(actor) : [];
  const disabled = blocked.filter((v) => skills?.some((s) => s.version === v));
  const personalSkill = await invocation(actor, row.personal_skills, data.text, selected, blocked);
  const historyStart = performance.now();
  const history = row.target && !row.external_task ? await contextFor(data.sessionId) : undefined;
  if (history) onHistoryRead?.(Math.round(performance.now() - historyStart));
  return execution.parse({
    ...(personalSkill && { personalSkill }),
    ...(disabled.length && { disabledSkills: disabled }),
    ...sources,
    runId: lease.id,
    sessionId: data.sessionId,
    text: data.text,
    target: row.target,
    workspaceVersion: row.workspace_version,
    workspaceKey: row.workspace_key ?? undefined,
    transcriptVersion: row.transcript_version ?? undefined,
    pinnedSource: row.pinned_source ?? undefined,
    workspaceGit: row.workspace_git ?? undefined,
    harnessState: row.harness_state,
    workCheckpoint: row.work_checkpoint ?? undefined,
    storageScope: row.storage_scope ?? undefined,
    sandboxScope: row.sandbox_id ? (row.sandbox_scope ?? undefined) : undefined,
    sandboxId: row.sandbox_id ?? undefined,
    projectContext: row.external_task ? undefined : (row.project_context ?? undefined),
    externalTask: row.external_task ?? undefined,
    history,
  });
}
