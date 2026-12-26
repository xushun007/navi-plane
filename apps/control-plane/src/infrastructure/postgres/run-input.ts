import { createHash } from "node:crypto";
import { answerPreview, contextWindow, execution } from "@navi/protocol/internal";
import { type Artifact, run, session, type Upload } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { download, htmlHistory, projectChain } from "./artifact-queries.ts";
import { disabledSkills } from "./capabilities.ts";
import { client, db } from "./database.ts";
import { type Lease, owned } from "./guards.ts";
import { invocation } from "./skills.ts";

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
    CASE WHEN r.status='SUCCEEDED' THEN left(r.answer,${answerPreview}) END AS answer,
    r.status='SUCCEEDED' AND length(r.answer)>${answerPreview} AS truncated
  FROM numbered n JOIN runs r ON r.id=n.id
  WHERE n.turn=1 OR n.turn>n.total-${contextWindow - 1}
     OR (n.gap AND (n.gap_number=1 OR n.gap_number>n.gaps-${contextWindow - 1}))
  ORDER BY n.turn`;
  return { total: rows[0]?.total ?? 0, gaps: rows[0]?.gaps ?? 0, turns: rows };
}

export async function loadInput(lease: Lease) {
  const [row] =
    await db.execute(sql`SELECT r.*,s.target,s.personal_skills,s.workspace_version,s.harness_state,s.work_checkpoint,
 CASE WHEN s.sandbox->>'state' IN ('running','paused') THEN s.sandbox->>'id' END AS sandbox_id,s.tenant_id,s.owner_id FROM
 (SELECT * FROM runs WHERE ${owned(lease)} AND NOT dispatched) r
 JOIN sessions s ON s.id=r."sessionId"`);
  if (!row) return;
  const data = run.parse(row);
  const actor = { tenantId: String(row.tenant_id), ownerId: String(row.owner_id) };
  const files: Upload[] = [];
  for (const info of data.files) {
    const file = await download(actor, data.sessionId, info.id);
    if (
      !file ||
      info.kind !== "input" ||
      file.name !== info.name ||
      createHash("sha256").update(file.data).digest("hex") !== info.sha256
    )
      throw new Error("Invalid queued attachment");
    files.push({ name: info.name, data: file.data.toString("base64") });
  }
  let artifactSource: Artifact | undefined;
  let projectSource: Artifact[] | undefined;
  if (data.artifact?.projectVersion) {
    const ref = data.artifact;
    const chain = await db.transaction((tx) => projectChain(tx, actor, data.sessionId, ref.fileId));
    const version = chain?.history[data.artifact.projectVersion - 1];
    if (!version?.some((f) => f.id === ref.baseId)) throw new Error("Missing project version");
    projectSource = await Promise.all(
      version.map(async (info) => {
        const file = await download(actor, data.sessionId, info.id);
        if (
          !file ||
          file.name !== info.name ||
          createHash("sha256").update(file.data).digest("hex") !== info.sha256
        )
          throw new Error("Invalid project source");
        return { name: file.name, content: file.data.toString("utf8") };
      }),
    );
  } else if (data.artifact) {
    const { fileId, baseId } = data.artifact;
    const chain = await htmlHistory(db, actor, data.sessionId, fileId);
    const head = chain?.files.at(-1);
    const file = await download(actor, data.sessionId, baseId);
    if (
      !file ||
      head?.id !== baseId ||
      file.name !== head.name ||
      createHash("sha256").update(file.data).digest("hex") !== head.sha256
    )
      throw new Error("Invalid saved HTML version");
    artifactSource = { name: file.name, content: file.data.toString("utf8") };
  }
  const selected = session.shape.target.parse(row.target);
  const skills = (selected?.agent ?? selected?.extensions)?.skills;
  const blocked = skills?.length || row.personal_skills ? await disabledSkills(actor) : [];
  const disabled = blocked.filter((v) => skills?.some((s) => s.version === v));
  const personalSkill = await invocation(actor, row.personal_skills, data.text, selected, blocked);
  return execution.parse({
    ...(personalSkill && { personalSkill }),
    ...(disabled.length && { disabledSkills: disabled }),
    artifactSource,
    projectSource,
    runId: lease.id,
    sessionId: data.sessionId,
    text: data.text,
    files,
    target: row.target,
    workspaceVersion: row.workspace_version,
    harnessState: row.harness_state,
    workCheckpoint: row.work_checkpoint ?? undefined,
    sandboxId: row.sandbox_id ?? undefined,
    history: row.target ? await contextFor(data.sessionId) : undefined,
  });
}
