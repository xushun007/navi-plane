import { createHash, randomUUID } from "node:crypto";
import { runEvent } from "@navi/protocol/events";
import { answerPreview, contextWindow, execution, type Publication } from "@navi/protocol/internal";
import type {
  Artifact,
  ArtifactRef,
  FileInfo,
  HttpEvent,
  Step,
  Upload,
} from "@navi/protocol/public";
import {
  artifactRef,
  fileInfo,
  type ProjectDecision,
  type ProjectEdit,
  projectHistory,
  type ReviewState,
  type Run,
  run,
  type SteerInput,
  session,
  steerInput,
  steeringItem,
  submissionReceipt,
  type Target,
  type Usage,
  webProject,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { Principal } from "../../http/identity.ts";
import type { NodeInfo } from "../../modules/scheduling/registry.ts";
import { artifacts } from "../files/artifacts.ts";
import { client, db } from "./database.ts";
import { invocation, snapshotSkills } from "./skills.ts";

export { db };
export const closeStore = () => client.end();
const now = sql`extract(epoch from clock_timestamp())*1000`;
export type Lease = { id: string; fence: string };
// Public reads and mutations are scoped through the immutable parent session.
export const visible = (actor: Principal) =>
  sql`s.tenant_id=${actor.tenantId} AND s.owner_id=${actor.ownerId}`;
const visibleRun = (actor: Principal) =>
  sql`EXISTS (SELECT 1 FROM sessions s WHERE s.id=runs."sessionId" AND ${visible(actor)})`;
const deadline = sql`clock_timestamp()+interval '15 seconds'`;
// Read-only eligibility checks must not lock Run ahead of Session.
export const owned = (lease: Lease) =>
  sql`id=${lease.id} AND status='RUNNING' AND fence=${lease.fence} AND lease_until>clock_timestamp()`;

// A plain UPDATE can test the clock before waiting for a tuple lock. Materialize
// the locked row so the planner cannot push the deadline check below LockRows.
export const writable = (lease: Lease) => sql`id=(
  WITH locked AS MATERIALIZED (
    SELECT id,status,fence,lease_until FROM runs WHERE id=${lease.id} FOR UPDATE
  ) SELECT id FROM locked WHERE ${owned(lease)}
)`;

export async function claim(id?: string): Promise<Lease | undefined> {
  const [row] = await db.execute(sql`WITH candidate AS (
 SELECT id FROM runs WHERE status='RUNNING' AND NOT dispatched
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 ${id ? sql`AND id=${id}` : sql.raw("")}
 ORDER BY started,id LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE runs r SET fence=fence+1,lease_until=${deadline}
 FROM candidate WHERE r.id=candidate.id RETURNING r.id,r.fence::text`);
  if (row) return { id: String(row.id), fence: String(row.fence) };
}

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

export async function disabledSkills(actor: Principal) {
  const rows = await db.execute<{ version: string }>(
    sql`SELECT version FROM disabled_skills WHERE tenant_id=${actor.tenantId} AND owner_id=${actor.ownerId}`,
  );
  return rows.map((r) => r.version);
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
    const history = await projectVersions(actor, data.sessionId, ref.fileId);
    const version = Array.isArray(history) ? history[data.artifact.projectVersion - 1] : undefined;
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
// Serialize only the database reservation. Never hold a lock across network I/O.
export async function dispatch(lease: Lease, nodes: NodeInfo[]) {
  return db.transaction(async (tx) => {
    // Reserve before exposing a reusable guest or a persistent mount to the agent.
    // Acquire Session before Run and before the global capacity lock.
    const [guest] = await tx.execute(sql`SELECT s.id FROM sessions s
      JOIN runs r ON r."sessionId"=s.id WHERE r.id=${lease.id}
      AND (s.sandbox->>'state' IN ('running','paused') OR s.target->'cloud'->>'storage'='agenticfs')
      FOR UPDATE OF s`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(4311007)`);
    const load = await tx.execute(sql`SELECT "runtimeId", count(*)::int AS active
 FROM runs WHERE status='RUNNING' AND dispatched GROUP BY "runtimeId"`);
    const candidates = nodes
      .map((node) => {
        const active = Math.max(
          node.active,
          Number(load.find((r) => r.runtimeId === node.runtimeId)?.active ?? 0),
        );
        return { node, ratio: active / node.capacity };
      })
      .filter((c) => c.ratio < 1)
      .sort((a, b) => a.ratio - b.ratio);
    // Check after reservation contention. A slot appearing after the deadline
    // must not revive an expired queue entry or interrupt an authorized run.
    const expired =
      await tx.execute(sql`UPDATE runs SET status='FAILED',failure='unavailable',finished=${now},sequence=sequence+1
      WHERE ${writable(lease)} AND NOT dispatched AND started<=${now}-180000 RETURNING id`);
    if (expired.length) return;
    const selected = candidates[0]?.node;
    if (!selected) {
      // No authorization was granted. Yield the slot so unrelated runs can progress.
      await tx.execute(sql`UPDATE runs SET fence=fence+1,lease_until=clock_timestamp()+interval '1 second'
 WHERE ${writable(lease)} AND NOT dispatched`);
      return;
    }
    const rows = await tx.execute(
      sql`UPDATE runs SET dispatched=true,"runtimeId"=${selected.runtimeId},sequence=sequence+1 WHERE ${writable(lease)} AND NOT dispatched RETURNING id`,
    );
    if (!rows.length) return;
    if (guest) {
      const [reserved] = await tx.execute(sql`UPDATE sessions SET sandbox_writer=${lease.id}
        WHERE id=${guest.id} AND sandbox_writer IS NULL RETURNING id`);
      if (!reserved) throw Error("Sandbox writer not released");
    }
    return selected;
  });
}
// Only a matching pre-execution receipt can end a dispatched Run without
// quarantining its guest. Lock Session before Run, like successful publication.
export async function rejectDispatch(lease: Lease, runtimeId: string) {
  return db.transaction(async (tx) => {
    const [session] =
      await tx.execute(sql`SELECT s.id FROM sessions s JOIN runs r ON s.id=r."sessionId"
      WHERE r.id=${lease.id} FOR UPDATE OF s`);
    if (!session) return false;
    const [rejected] = await tx.execute(sql`UPDATE runs SET status='FAILED',failure='not_started',
      finished=${now},sequence=sequence+1 WHERE ${writable(lease)} AND dispatched AND "runtimeId"=${runtimeId} RETURNING id`);
    if (!rejected) return false;
    await tx.execute(sql`UPDATE sessions SET sandbox_writer=NULL
      WHERE id=${session.id} AND sandbox_writer=${lease.id}`);
    return true;
  });
}

export async function renew(lease: Lease) {
  const rows = await db.execute(
    sql`UPDATE runs SET lease_until=${deadline} WHERE ${writable(lease)} RETURNING id`,
  );
  return rows.length === 1;
}
export async function cancelRun(actor: Principal, id: string) {
  return db.execute(
    sql`UPDATE runs SET status='CANCELLED',finished=${now},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='RUNNING' RETURNING id AS "runId","sessionId","runtimeId",trace->>'id' AS "traceId"`,
  );
}

export const listSessions = async (actor: Principal) =>
  session
    .array()
    .parse(
      await db.execute(
        sql`SELECT id,title,target,personal_skills AS "personalSkills" FROM sessions s WHERE ${visible(actor)} ORDER BY updated DESC`,
      ),
    );
export const createSession = async (actor: Principal, target: Target) =>
  session.parse(
    (
      await db.execute(
        sql`INSERT INTO sessions(tenant_id,owner_id,title,target,personal_skills) VALUES (${actor.tenantId},${actor.ownerId},'新会话',${target ? JSON.stringify(target) : null}::jsonb,${snapshotSkills(actor, target)}) RETURNING *, personal_skills AS "personalSkills"`,
      )
    )[0],
  );
export async function history(actor: Principal, id: string) {
  const rows =
    await db.execute(sql`SELECT r.* FROM sessions s LEFT JOIN runs r ON s.id=r."sessionId"
    WHERE s.id=${id} AND ${visible(actor)} ORDER BY r.started`);
  if (!rows.length) return null;
  return rows[0].id === null ? [] : run.array().parse(rows);
}
export const getRun = async (actor: Principal, id: string) => {
  const [row] = await db.execute(sql`SELECT * FROM runs WHERE id=${id} AND ${visibleRun(actor)}`);
  return row ? run.parse(row) : undefined;
};
// Serialize submissions with completion and acknowledgement on the same Run row.
// A retry may still read its committed receipt after the Run has ended.
export function enqueueSteering(actor: Principal, runId: string, input: SteerInput) {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute(sql`SELECT r.status,s.target IS NOT NULL AS supported,
      (SELECT item FROM jsonb_array_elements(r.steering) item WHERE item->>'id'=${input.id}) AS prior
      FROM runs r JOIN sessions s ON s.id=r."sessionId"
      WHERE r.id=${runId} AND ${visible(actor)} FOR UPDATE OF r`);
    if (!row) return null;
    if (row.prior) {
      const prior = steeringItem.parse(row.prior);
      return prior.text === input.text ? prior : ("KEY_CONFLICT" as const);
    }
    if (!row.supported) return "STEERING_UNSUPPORTED" as const;
    if (row.status !== "RUNNING") return "RUN_CLOSED" as const;
    const [saved] = await tx.execute(sql`UPDATE runs SET steering=steering ||
      jsonb_build_object('id',${input.id}::text,'text',${input.text}::text,'status','queued','created',${now}),
      sequence=sequence+1 WHERE id=${runId} RETURNING steering->-1 AS receipt`);
    return steeringItem.parse(saved.receipt);
  });
}

export async function pendingSteering(lease: Lease): Promise<SteerInput[]> {
  const rows = await db.execute(sql`SELECT item->>'id' AS id, item->>'text' AS text
    FROM runs, jsonb_array_elements(steering) WITH ORDINALITY AS entries(item, ord)
    WHERE ${owned(lease)} AND dispatched AND item->>'status'='queued' ORDER BY ord`);
  return steerInput.array().parse(rows);
}

// An SDK receipt can overtake the HTTP handoff. Never move an applied item
// backwards or advance the public sequence for a replayed acknowledgement.
export async function markSteering(lease: Lease, id: string, status: "accepted" | "applied") {
  const rows = await db.execute(sql`WITH writable AS (
    SELECT id,steering FROM runs WHERE ${writable(lease)} AND dispatched FOR UPDATE
  ), matched AS (
    SELECT id,ord-1 AS idx,item->>'status' AS previous FROM writable,
      jsonb_array_elements(steering) WITH ORDINALITY AS entries(item,ord)
      WHERE item->>'id'=${id}
  ), changed AS (
    UPDATE runs SET steering=jsonb_set(steering,ARRAY[m.idx::text,'status'],to_jsonb(${status}::text)),
      sequence=sequence+1 FROM matched m WHERE runs.id=m.id AND m.previous<>'applied'
      AND m.previous<>${status}
  ) SELECT id FROM matched`);
  return rows.length === 1;
}

// A repeated snapshot is accepted without advancing the SSE cursor. The row lock
// checks the lease even when the plan has not changed.
export async function updatePlan(lease: Lease, plan: Run["plan"]) {
  const rows = await db.execute(sql`WITH writable AS (
    SELECT id, plan, ${JSON.stringify(plan)}::jsonb AS incoming FROM runs
    WHERE ${writable(lease)} AND dispatched FOR UPDATE
  ), changed AS (
    UPDATE runs SET plan=w.incoming,sequence=sequence+1 FROM writable w
    WHERE runs.id=w.id AND w.plan IS DISTINCT FROM w.incoming
  ) SELECT id FROM writable`);
  return rows.length === 1;
}
export async function updateContext(lease: Lease, context: NonNullable<Run["context"]>) {
  const rows = await db.execute(
    sql`UPDATE runs SET context=${JSON.stringify(context)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)} AND dispatched RETURNING id`,
  );
  return rows.length === 1;
}
export async function attachTrace(lease: Lease, trace: NonNullable<Run["trace"]>) {
  const rows = await db.execute(
    sql`UPDATE runs SET trace=${JSON.stringify(trace)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)} AND dispatched AND trace IS NULL RETURNING id`,
  );
  return rows.length === 1;
}
export const markThinking = (lease: Lease, durationMs: number | null) =>
  db.execute(
    sql`UPDATE runs SET thinking=coalesce(thinking,'{}'::jsonb) || ${JSON.stringify({ durationMs })}::jsonb,sequence=sequence+1 WHERE ${writable(lease)}`,
  );
export const append = async (lease: Lease, chunk: string, field: "delta" | "thinking.delta") =>
  field === "thinking.delta"
    ? db.execute(
        sql`UPDATE runs SET thinking=jsonb_set(thinking,'{text}',to_jsonb(coalesce(thinking->>'text','') || ${chunk}::text)),sequence=sequence+1 WHERE ${writable(lease)} AND thinking IS NOT NULL RETURNING id`,
      )
    : db.execute(
        sql`UPDATE runs SET answer=answer || ${chunk}, sequence=sequence+1 WHERE ${writable(lease)} RETURNING id`,
      );
export async function finish(
  lease: Lease,
  status: "FAILED" | "INTERRUPTED",
  failure: string | null = null,
) {
  await db.execute(
    sql`UPDATE runs SET status=${status},failure=${failure},finished=${now},sequence=sequence+1 WHERE ${writable(lease)}`,
  );
}

function prepareFile(name: string, data: Buffer, kind: FileInfo["kind"]) {
  const info: FileInfo = {
    name,
    id: randomUUID(),
    kind,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  return { info, data };
}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PreparedFile = ReturnType<typeof prepareFile>;
async function persistFiles(sessionId: string, files: PreparedFile[]) {
  for (const { info, data } of files) await artifacts.put({ sessionId, ...info }, data);
}
async function insertFiles(tx: Transaction, id: string, files: PreparedFile[]) {
  for (const { info } of files)
    await tx.execute(
      sql`INSERT INTO run_files(id,run_id,name,bytes,sha256) VALUES (${info.id},${id},${info.name},${info.bytes},${info.sha256})`,
    );
}
export async function download(actor: Principal, sessionId: string, fileId: string) {
  const [file] = await db.execute(
    sql`SELECT f.id,f.bytes,f.sha256,f.name,s.id AS session FROM run_files f JOIN runs r ON f.run_id=r.id JOIN sessions s ON s.id=r."sessionId" WHERE ${visible(actor)} AND r."sessionId"=${sessionId} AND f.id=${fileId}`,
  );
  if (!file || typeof file.name !== "string") return null;
  const data = await artifacts.get({
    sessionId: String(file.session),
    id: String(file.id),
    bytes: Number(file.bytes),
    sha256: String(file.sha256),
  });
  return { name: file.name, data };
}
export async function updateSteps(lease: Lease, steps: Step[], checkpoint?: string) {
  const update = sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)}`;
  if (!checkpoint) {
    await db.execute(update);
    return;
  }
  await db.transaction(async (tx) => {
    // Match submit and succeed. Recheck ownership after waiting for the session.
    const [session] =
      await tx.execute(sql`SELECT s.id,s.workspace_version,s.work_checkpoint FROM sessions s JOIN
      (SELECT "sessionId" FROM runs WHERE ${owned(lease)}) r ON s.id=r."sessionId"
      FOR UPDATE OF s`);
    if (!session) return;
    const [changed] =
      await tx.execute(sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb, sequence=sequence+1,
        work_base=CASE WHEN work_end IS NULL THEN ${session.workspace_version}::uuid ELSE work_base END,
        work_start=CASE WHEN work_end IS NULL THEN ${session.work_checkpoint}::uuid ELSE work_start END,
        work_end=${checkpoint},"workChanges"=true WHERE ${writable(lease)} RETURNING "sessionId"`);
    if (changed)
      await tx.execute(
        sql`UPDATE sessions SET work_checkpoint=${checkpoint} WHERE id=${changed.sessionId}`,
      );
  });
}
export async function receipt(actor: Principal, key: string, sessionId?: string) {
  const scope = sessionId ? sql`s.id=${sessionId}` : sql`s.creation_key=${key}`;
  const [row] =
    await db.execute(sql`SELECT r.id,r."sessionId",s.target FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(actor)} AND ${scope} AND r.request_key=${key}`);
  return row
    ? { data: submissionReceipt.parse(row), target: session.shape.target.parse(row.target) }
    : null;
}

export function submit(
  actor: Principal,
  destination: string | Target,
  text: string,
  key: string,
  files: Upload[] = [],
  continueFrom?: string,
  artifact?: ArtifactRef,
) {
  return db.transaction((tx) =>
    admit(tx, actor, destination, { text, key, files, continueFrom, artifact }),
  );
}

export function submitEvent(actor: Principal, input: HttpEvent, target: Target | undefined) {
  return db.transaction(async (tx) => {
    const origin = { source: input.source, eventId: input.eventId };
    const owner = JSON.stringify([actor.tenantId, actor.ownerId]);
    // Serialize identical deliveries before allocating a Session. Hash collisions
    // only serialize unrelated requests. The unique index uses the full identity.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([owner, origin])}, 0))`,
    );
    const [prior] = await tx.execute(sql`SELECT r.id,r."sessionId",r.text,s.target->>'ref' AS ref,
        s.creation_key IS NOT DISTINCT FROM r.request_key AS initial
      FROM runs r JOIN sessions s ON s.id=r."sessionId"
      WHERE r.event_owner=${owner}::jsonb AND r.origin=${JSON.stringify(origin)}::jsonb AND ${visible(actor)}`);
    if (prior) {
      const matches =
        "sessionId" in input
          ? !prior.initial && prior.sessionId === input.sessionId
          : prior.initial && prior.ref === input.ref;
      if (!matches || prior.text !== input.text) return "KEY_CONFLICT" as const;
      return { data: submissionReceipt.parse(prior) };
    }
    const destination = "sessionId" in input ? input.sessionId : target;
    if (destination === undefined || ("ref" in input && (target?.ref ?? null) !== input.ref))
      return "UNAVAILABLE" as const;
    return admit(tx, actor, destination, {
      text: input.text,
      key: randomUUID(),
      files: [],
      origin,
    });
  });
}

type Submission = {
  text: string;
  key: string;
  files: Upload[];
  continueFrom?: string;
  artifact?: ArtifactRef;
  origin?: Run["origin"];
};
async function admit(
  tx: Transaction,
  actor: Principal,
  destination: string | Target,
  { text, key, files, continueFrom, artifact, origin }: Submission,
) {
  let id: string;
  let managingSandbox = false;
  let hasWriter = false;
  if (typeof destination === "string") {
    id = destination;
    const [parent] = await tx.execute(
      sql`SELECT id,sandbox_writer,sandbox->'pending' AS pending,sandbox_until>clock_timestamp() AS reserved FROM sessions s WHERE id=${id} AND ${visible(actor)} FOR UPDATE`,
    );
    if (!parent) return null;
    managingSandbox = !!parent.reserved;
    hasWriter = !!parent.sandbox_writer || !!parent.pending;
  } else {
    // The unique key serializes concurrent first messages across control planes.
    const [row] =
      await tx.execute(sql`INSERT INTO sessions(tenant_id,owner_id,title,target,creation_key,personal_skills)
        VALUES (${actor.tenantId},${actor.ownerId},'新会话',${destination ? JSON.stringify(destination) : null}::jsonb,${key},${snapshotSkills(actor, destination)})
        ON CONFLICT (tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key RETURNING *`);
    const parent = session.parse(row);
    if (parent.target?.ref !== destination?.ref) return "KEY_CONFLICT" as const;
    id = parent.id;
  }
  const [existing] = await tx.execute(
    sql`SELECT * FROM runs WHERE "sessionId"=${id} AND request_key=${key}`,
  );
  const inputs = files.map((file) =>
    prepareFile(file.name, Buffer.from(file.data, "base64"), "input"),
  );
  const metadata = inputs.map((file) => file.info);
  if (existing) {
    const data = run.parse(existing);
    const prior = data.files.filter((file) => file.kind === "input");
    if (
      !!data.origin !== !!origin ||
      data.text !== text ||
      data.artifact?.fileId !== artifact?.fileId ||
      data.artifact?.baseId !== artifact?.baseId ||
      data.artifact?.projectVersion !== artifact?.projectVersion ||
      prior.length !== metadata.length ||
      prior.some((file, i) => file.sha256 !== metadata[i].sha256 || file.name !== metadata[i].name)
    )
      return "KEY_CONFLICT" as const;
    return { data };
  }
  if (managingSandbox) return "SESSION_BUSY" as const;
  if (hasWriter) {
    const [active] = await tx.execute(
      sql`SELECT FROM runs WHERE "sessionId"=${id} AND status='RUNNING'`,
    );
    return active ? ("SESSION_BUSY" as const) : ("SANDBOX_UNCONFIRMED" as const);
  }
  // The session lock serializes new prompts. A replay above must still return
  // its original receipt even though the accepted continuation is now newer.
  if (continueFrom) {
    const [last] = await tx.execute(
      sql`SELECT id,status FROM runs WHERE "sessionId"=${id} ORDER BY started DESC,id DESC LIMIT 1`,
    );
    if (last?.id !== continueFrom || last.status !== "INTERRUPTED")
      return "STALE_CONTINUATION" as const;
  }
  if (artifact?.projectVersion) {
    const chain = await projectChain(tx, actor, id, artifact.fileId);
    if (!chain) return null;
    const { history, entry } = chain;
    if (
      history.length !== artifact.projectVersion ||
      history.at(-1)?.find((f) => f.name === entry)?.id !== artifact.baseId
    )
      return "STALE_VERSION" as const;
  } else if (artifact) {
    const chain = await htmlHistory(tx, actor, id, artifact.fileId, true);
    if (!chain) return null;
    if (chain.files.at(-1)?.id !== artifact.baseId) return "STALE_VERSION" as const;
  }
  const [created] = await tx.execute(
    sql`INSERT INTO runs("sessionId",request_key,text,files,artifact,event_owner,origin)
      VALUES (${id},${key},${text},${JSON.stringify(metadata)}::jsonb,${artifact ? JSON.stringify(artifact) : null}::jsonb,
        ${origin ? JSON.stringify([actor.tenantId, actor.ownerId]) : null}::jsonb,${origin ? JSON.stringify(origin) : null}::jsonb)
      ON CONFLICT DO NOTHING RETURNING *`,
  );
  if (!created) return "SESSION_BUSY" as const;
  const data = run.parse(created);
  await persistFiles(id, inputs);
  await insertFiles(tx, data.id, inputs);
  await tx.execute(
    sql`UPDATE sessions SET updated=now(), title=CASE WHEN title='新会话' THEN left(${text},32) ELSE title END WHERE id=${id}`,
  );
  return { data };
}

export async function succeed(
  lease: Lease,
  publication: Publication | null,
  usage?: Usage,
  artifacts: Artifact[] = [],
) {
  const outputs = artifacts.map((file) =>
    prepareFile(file.name, Buffer.from(file.content), "output"),
  );
  return db.transaction(async (tx) => {
    // Use the same session -> original file lock order as submission.
    const [bound] = await tx.execute(sql`SELECT r.artifact,s.id,s.tenant_id,s.owner_id FROM
      (SELECT "sessionId",artifact FROM runs WHERE ${owned(lease)}) r
      JOIN sessions s ON s.id=r."sessionId" FOR UPDATE OF s`);
    let revision: { original: string; version: number; file: FileInfo } | undefined;
    if (!bound) return false;
    if (bound.artifact != null) {
      const { fileId, baseId, projectVersion } = artifactRef.parse(bound.artifact);
      const actor = { tenantId: String(bound.tenant_id), ownerId: String(bound.owner_id) };
      if (projectVersion) {
        const chain = await projectChain(tx, actor, String(bound.id), fileId);
        const base = chain?.history[projectVersion - 1];
        const names = outputs.map((o) => o.info.name);
        if (
          !base ||
          new Set(names).size !== names.length ||
          names.some((name) => !base.some((f) => f.name === name))
        )
          throw new Error("Invalid project proposal");
      } else {
        const chain = await htmlHistory(tx, actor, String(bound.id), fileId, true);
        if (!chain || chain.files.at(-1)?.id !== baseId) throw new Error("Stale HTML version");
        const matches = outputs.filter(({ info }) => info.name === chain.files[0].name);
        if (matches.length > 1) throw new Error("Duplicate HTML revision");
        if (matches.length) {
          const file = matches[0].info;
          file.originalId = fileId;
          revision = { original: fileId, version: chain.files.length + 1, file };
        }
      }
    }
    // Recheck the lease after file I/O. Only committed metadata exposes a file.
    await persistFiles(String(bound.id), outputs);
    const [completed] = await tx.execute(
      sql`UPDATE runs SET status='SUCCEEDED',files=files || ${JSON.stringify(outputs.map((output) => output.info))}::jsonb,usage=${usage ? JSON.stringify(usage) : null}::jsonb,finished=${now},sequence=sequence+1 WHERE ${writable(lease)} RETURNING "sessionId"`,
    );
    if (completed) await insertFiles(tx, lease.id, outputs);
    if (completed && revision)
      await insertRevision(tx, revision.original, revision.version, revision.file);
    if (completed && publication) {
      await tx.execute(
        sql`UPDATE sessions SET workspace_version=${publication.workspaceVersion},
        harness_state=${publication.harnessState ? JSON.stringify(publication.harnessState) : null}::jsonb,
        work_checkpoint=NULL,sandbox_writer=NULL WHERE id=${completed.sessionId}`,
      );
      // The unique active Run and transaction fence publication together.
      if (publication.harnessState)
        await tx.execute(sql`UPDATE runs SET context_handled=true
        WHERE "sessionId"=${completed.sessionId} AND status IN ('INTERRUPTED','FAILED','CANCELLED')
        AND NOT context_handled`);
    }
    return Boolean(completed);
  });
}

export async function saveFeedback(actor: Principal, id: string, value: Run["feedback"]) {
  const [row] = await db.execute(
    sql`UPDATE runs SET feedback=${value},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='SUCCEEDED' RETURNING *`,
  );
  return row ? run.parse(row) : null;
}

// Once dispatch was authorized we cannot prove that retrying is safe.
export async function reconcile() {
  return db.execute(sql`WITH expired AS (
    SELECT id FROM runs WHERE status='RUNNING' AND dispatched AND lease_until<=clock_timestamp()
    ORDER BY lease_until LIMIT 100 FOR UPDATE SKIP LOCKED
  ) UPDATE runs r SET status='INTERRUPTED',finished=${now},sequence=sequence+1
    FROM expired WHERE r.id=expired.id RETURNING r.id AS "runId",r."sessionId",r."runtimeId",r.trace->>'id' AS "traceId"`);
}

export const listenSteering = (notify: (id: string) => void) =>
  client.listen("navi_steering", notify);
export const listenRuns = (notify: (id: string) => void) =>
  client.listen("navi_run_events", notify);
export const eventPage = async (actor: Principal, id: string, after: number) => {
  const rows = await client`SELECT e.run_id AS "runId",e.sequence,e.payload FROM run_events e
 JOIN runs r ON r.id=e.run_id JOIN sessions s ON s.id=r."sessionId"
 WHERE e.run_id=${id} AND s.tenant_id=${actor.tenantId} AND s.owner_id=${actor.ownerId}
 AND e.sequence>${after} ORDER BY e.sequence LIMIT 64`;
  return rows.map((row) =>
    runEvent.parse({ ...row.payload, runId: row.runId, sequence: row.sequence }),
  );
};

async function insertRevision(tx: Transaction, original: string, version: number, file: FileInfo) {
  await tx.execute(sql`INSERT INTO html_revisions(original,version,file_id,sha256)
    VALUES (${original},${version},${file.id},${file.sha256})`);
}

// All version writers serialize on the original file. Read the chain in a
// separate statement after acquiring the lock to see any preceding commit.
async function htmlHistory(
  tx: Pick<Transaction, "execute">,
  actor: Principal,
  sessionId: string,
  fileId: string,
  lock = false,
) {
  const [root] = await tx.execute(sql`
      SELECT item AS metadata, f.run_id FROM run_files f
      JOIN runs r ON r.id=f.run_id JOIN sessions s ON s.id=r."sessionId"
      CROSS JOIN LATERAL jsonb_array_elements(r.files) item
      WHERE f.id=${fileId} AND s.id=${sessionId} AND ${visible(actor)}
        AND item->>'id'=f.id::text AND item->>'kind'='output'
        AND NOT (item ? 'originalId') AND lower(right(f.name,5))='.html' AND r.status='SUCCEEDED'
      ${lock ? sql`FOR UPDATE OF f` : sql``}`);
  if (!root) return null;
  const original = fileInfo.parse(root.metadata);
  const rows = await tx.execute(sql`
      SELECT f.id,f.name,f.bytes,'output' AS kind,v.sha256
      FROM html_revisions v JOIN run_files f ON f.id=v.file_id
      WHERE v.original=${fileId} ORDER BY v.version`);
  const files = [original, ...rows.map((row) => fileInfo.parse(row))];
  return { files, runId: String(root.run_id) };
}

// Only the original output can anchor a history. Revisions never modify the run
// transcript or the SDK's view of an earlier tool result.
export function versions(
  actor: Principal,
  sessionId: string,
  fileId: string,
  edit?: { baseId: string; content: string },
) {
  return db.transaction(async (tx) => {
    const chain = await htmlHistory(tx, actor, sessionId, fileId, !!edit);
    if (!chain) return null;
    const { files, runId } = chain;
    const original = files[0];
    if (!edit) return files;
    const next = prepareFile(original.name, Buffer.from(edit.content), "output");
    const latest = files.at(-1);
    // A retry after a lost acknowledgement can observe its own committed content.
    if (latest?.sha256 === next.info.sha256) return files;
    if (latest?.id !== edit.baseId) return "conflict";
    const [busy] = await tx.execute(sql`SELECT id FROM runs WHERE "sessionId"=${sessionId}
        AND status='RUNNING' AND artifact->>'fileId'=${original.id}`);
    if (busy) return "busy";
    await persistFiles(sessionId, [next]);
    await insertFiles(tx, runId, [next]);
    await insertRevision(tx, fileId, files.length + 1, next.info);
    return [...files, next.info];
  });
}

// Resolve the immutable original from the session, never from client-supplied file IDs.
// Each manual revision stores a manifest, sharing untouched file data with earlier versions.
export function projectVersions(
  actor: Principal,
  sessionId: string,
  fileId: string,
  edit?: ProjectEdit,
) {
  return db.transaction(async (tx) => {
    const chain = await projectChain(tx, actor, sessionId, fileId, !!edit);
    if (!chain) return null;
    return edit ? writeProject(tx, chain, edit) : chain.history;
  });
}

async function projectChain(
  tx: Transaction,
  actor: Principal,
  sessionId: string,
  fileId: string,
  lock = false,
) {
  const [original] = await tx.execute(sql`SELECT r.files,r.id FROM sessions s
      JOIN runs r ON r."sessionId"=s.id JOIN run_files f ON f.run_id=r.id
      WHERE NOT (coalesce(r.artifact,'{}'::jsonb) ? 'projectVersion') AND ${visible(actor)} AND s.id=${sessionId} AND f.id=${fileId} AND r.status='SUCCEEDED'
      ${lock ? sql`FOR UPDATE OF s` : sql``}`);
  if (!original) return null;
  const source = webProject(fileInfo.array().parse(original.files), sessionId);
  if (source?.file.id !== fileId) return null;
  const revisions = await tx.execute(
    sql`SELECT files FROM project_revisions WHERE original=${fileId} ORDER BY version`,
  );
  const history = projectHistory.parse([source.project, ...revisions.map((r) => r.files)]);
  return { sessionId, history, entry: source.file.name, runId: String(original.id), fileId };
}
async function writeProject(
  tx: Transaction,
  { sessionId, history, runId, fileId }: NonNullable<Awaited<ReturnType<typeof projectChain>>>,
  edit: ProjectEdit,
) {
  const head = history[history.length - 1];
  const changes = new Map(edit.files.map((f) => [f.name, f.content]));
  if ([...changes.keys()].some((name) => !head.some((f) => f.name === name)))
    return "invalid" as const;
  const updates = edit.files
    .map((f) => prepareFile(f.name, Buffer.from(f.content), "output"))
    .filter(({ info }) => head.find((f) => f.name === info.name)?.sha256 !== info.sha256);
  if (!updates.length) return history;
  if (edit.baseVersion !== history.length) return "conflict" as const;
  const next = head.map((file) => updates.find((u) => u.info.name === file.name)?.info ?? file);
  await persistFiles(sessionId, updates);
  await insertFiles(tx, runId, updates);
  await tx.execute(sql`INSERT INTO project_revisions(original,version,files)
      VALUES (${fileId},${history.length + 1},${JSON.stringify(next)}::jsonb)`);
  return [...history, next];
}

export function reviewProject(
  actor: Principal,
  id: string,
  decision?: ProjectDecision,
): Promise<ReviewState | "conflict" | "invalid" | null> {
  return db.transaction(async (tx) => {
    const [proposal] =
      await tx.execute(sql`SELECT r.artifact,r.files,s.id FROM runs r JOIN sessions s ON s.id=r."sessionId"
    WHERE r.id=${id} AND ${visible(actor)} AND r.status='SUCCEEDED' AND r.artifact ? 'projectVersion'
    ${decision ? sql`FOR UPDATE OF s` : sql``}`);
    if (!proposal) return null;
    const ref = artifactRef.parse(proposal.artifact);
    const outputs = fileInfo
      .array()
      .parse(proposal.files)
      .filter((f) => f.kind === "output");
    if (!ref.projectVersion || !outputs.length) return null;
    const [row] = await tx.execute(sql`SELECT version FROM project_reviews WHERE run_id=${id}`);
    if (row)
      return row.version == null
        ? ({ status: "rejected" } as const)
        : ({ status: "applied", version: Number(row.version) } as const);
    if (!decision) return { status: "pending" } as const;
    let version: number | null = null;
    if (decision.action === "apply") {
      // Reviewers can select proposed files, never substitute their own bytes.
      for (const file of decision.files) {
        const proposed = outputs.find((out) => out.name === file.name);
        if (
          !proposed ||
          createHash("sha256").update(file.content).digest("hex") !== proposed.sha256
        )
          return "invalid" as const;
      }
      const chain = await projectChain(tx, actor, String(proposal.id), ref.fileId);
      if (!chain || chain.history.length !== ref.projectVersion) return "conflict" as const;
      const next = await writeProject(tx, chain, {
        baseVersion: ref.projectVersion,
        files: decision.files,
      });
      if (!Array.isArray(next)) return next;
      if (next.length === ref.projectVersion) return "invalid" as const;
      version = next.length;
    }
    await tx.execute(sql`INSERT INTO project_reviews(run_id,version) VALUES (${id},${version})`);
    return version === null
      ? ({ status: "rejected" } as const)
      : ({ status: "applied", version } as const);
  });
}

type WorkspaceRef = {
  sessionId: string;
  workspaceVersion: string | null;
  workCheckpoint: string | null;
};

export function workspaceVersion(ref: WorkspaceRef) {
  return createHash("sha256")
    .update(JSON.stringify([ref.sessionId, ref.workspaceVersion, ref.workCheckpoint]))
    .digest("hex");
}

export async function getWorkspace(actor: Principal, id: string) {
  const [row] = await db.execute<WorkspaceRef & { running: boolean; target: unknown }>(sql`
    SELECT s.id AS "sessionId",s.workspace_version AS "workspaceVersion",s.work_checkpoint AS "workCheckpoint",s.target,
      (s.sandbox_writer IS NOT NULL OR s.sandbox->'pending' IS NOT NULL OR coalesce(s.sandbox_until > clock_timestamp(),false) OR EXISTS (SELECT FROM runs WHERE "sessionId"=s.id AND status='RUNNING')) AS running
    FROM sessions s WHERE s.id=${id} AND ${visible(actor)}`);
  if (!row) return;
  const { target, running, ...ref } = row;
  const bound = session.shape.target.parse(target);
  if (bound?.sandbox || bound?.agent?.tools.includes("bash")) return { ref, running };
}

// Stage immutable files outside the transaction. Compare pointers after locking the
// session, then use a fresh snapshot to observe any submit that won the lock.
export async function commitWorkspace(actor: Principal, ref: WorkspaceRef, checkpoint: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.execute(sql`
      SELECT s.id FROM sessions s WHERE s.id=${ref.sessionId} AND ${visible(actor)}
      AND s.workspace_version IS NOT DISTINCT FROM ${ref.workspaceVersion}
      AND s.work_checkpoint IS NOT DISTINCT FROM ${ref.workCheckpoint} FOR UPDATE`);
    if (!current) return "STALE_VERSION";
    const [saved] = await tx.execute(sql`
      UPDATE sessions SET work_checkpoint=${checkpoint},updated=now()
      WHERE id=${ref.sessionId} AND sandbox_writer IS NULL AND sandbox->'pending' IS NULL AND (sandbox_until IS NULL OR sandbox_until<=clock_timestamp()) AND NOT EXISTS (
        SELECT FROM runs WHERE "sessionId"=${ref.sessionId} AND status='RUNNING'
      ) RETURNING id`);
    if (!saved) return "SESSION_BUSY";
  });
}

export async function workHistory(actor: Principal, sessionId: string, runId: string) {
  const [row] = await db.execute<{
    workspaceVersion: string | null;
    workCheckpoint: string | null;
    end: string;
  }>(sql`
 SELECT r.work_base AS "workspaceVersion",r.work_start AS "workCheckpoint",r.work_end AS "end"
 FROM sessions s JOIN runs r ON s.id=r."sessionId"
 WHERE s.id=${sessionId} AND r.id=${runId} AND r.status<>'RUNNING' AND r.work_end IS NOT NULL AND ${visible(actor)}`);
  if (row) {
    const { end, ...start } = row;
    return { before: { sessionId, ...start }, end };
  }
}
