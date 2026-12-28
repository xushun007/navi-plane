import { randomUUID } from "node:crypto";
import {
  type Identity,
  prompt,
  type Target,
  type TaskAction,
  type TaskSpec,
  taskDetail,
  taskPage,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { visible } from "./guards.ts";
import { admit } from "./submission.ts";

const owned = (actor: Identity) =>
  sql`t.tenant_id=${actor.tenantId} AND t.owner_id=${actor.ownerId}`;
const projection = sql`t.id,t.spec,t.session_id AS "sessionId",w.id AS "workspaceId",t.revision,t.cancellation,t.stage,t.due_at::text AS "dueAt",t.dispatch_error AS "dispatchError",
 t.updated_at::text AS updated,coalesce(last_run.ordinal,0) AS count,
 CASE WHEN t.cancellation IS NOT NULL THEN 'CANCELLED'
 WHEN t.dispatch_error IS NOT NULL THEN 'BLOCKED'
 WHEN t.due_at IS NOT NULL THEN 'SCHEDULED'
 WHEN r.status='SUCCEEDED' AND t.check_run=r.id THEN 'CHECKING'
 WHEN last_run.ordinal IS NULL THEN 'DRAFT'
 WHEN last_run.decision='accept' THEN 'DELIVERED'
 WHEN last_run.decision='reject' THEN 'CHANGES'
 WHEN r.status='RUNNING' THEN 'RUNNING'
 WHEN r.status='SUCCEEDED' THEN 'REVIEW'
 ELSE 'BLOCKED' END AS status`;
const source = sql`FROM tasks t LEFT JOIN workspaces w ON w.session_id=t.session_id
 AND w.tenant_id=t.tenant_id AND w.owner_id=t.owner_id
 LEFT JOIN LATERAL (SELECT * FROM task_runs WHERE task_id=t.id ORDER BY ordinal DESC LIMIT 1) last_run ON true
 LEFT JOIN runs r ON r.id=last_run.run_id`;

export async function tasks(actor: Identity, before?: string) {
  const rows = await db.execute(sql`SELECT ${projection} ${source} WHERE ${owned(actor)}
 ${before ? sql`AND (t.created_at,t.id)<(SELECT t.created_at,t.id FROM tasks t WHERE t.id=${before} AND ${owned(actor)})` : sql``}
 ORDER BY t.created_at DESC,t.id DESC LIMIT 31`);
  return taskPage.parse({ items: rows.slice(0, 30), more: rows.length > 30 });
}

async function detail(actor: Identity, id: string, tx: Transaction | typeof db) {
  const [row] = await tx.execute(sql`SELECT ${projection},
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'started',x.started,'status',x.status,
 'stage',a.stage,'scheduled',a.scheduled,'verification',a.verification,'instruction',a.instruction,'decision',a.decision,'note',a.note,'reviewedAt',a.reviewed_at)
 ORDER BY a.ordinal DESC),'[]'::jsonb)
 FROM task_runs a JOIN runs x ON x.id=a.run_id AND x."sessionId"=t.session_id
 WHERE a.task_id=t.id) AS attempts ${source} WHERE t.id=${id} AND ${owned(actor)}`);
  return row ? taskDetail.parse(row) : undefined;
}
export const getTask = (actor: Identity, id: string) => detail(actor, id, db);

export function createTask(actor: Identity, key: string, spec: TaskSpec) {
  return db.transaction(async (tx) => {
    if (spec.sessionId) {
      const [session] = await tx.execute(
        sql`SELECT 1 FROM sessions s WHERE s.id=${spec.sessionId} AND ${visible(actor)}`,
      );
      if (!session) return;
    }
    const body = JSON.stringify(spec);
    const [row] = await tx.execute<{
      id: string;
      matches: boolean;
    }>(sql`INSERT INTO tasks(tenant_id,owner_id,creation_key,spec,session_id,due_at)
 VALUES(${actor.tenantId},${actor.ownerId},${key},${body}::jsonb,${spec.sessionId ?? null},${spec.startAt ?? null})
 ON CONFLICT(tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key
 RETURNING id,spec=${body}::jsonb AS matches`);
    return row.matches ? { id: row.id } : "KEY_CONFLICT";
  });
}

export function changeTask(
  actor: Identity,
  id: string,
  key: string,
  input: TaskAction,
  target: Target | undefined,
) {
  return db.transaction((tx) => applyTask(tx, actor, id, key, input, target));
}

async function applyTask(
  tx: Transaction,
  actor: Identity,
  id: string,
  key: string,
  input: TaskAction,
  target: Target | undefined,
  scheduled = false,
) {
  // Lock the task before reading the version. Ordinary submissions never lock tasks.
  const [lock] = await tx.execute(
    sql`SELECT id FROM tasks t WHERE t.id=${id} AND ${owned(actor)} FOR UPDATE`,
  );
  if (!lock) return;
  const body = JSON.stringify(input);
  const [prior] = await tx.execute(
    sql`SELECT request=${body}::jsonb AS matches FROM task_receipts WHERE task_id=${id} AND request_key=${key}`,
  );
  if (prior) return prior.matches ? { id } : "KEY_CONFLICT";
  const task = await detail(actor, id, tx);
  if (!task) return;
  if (task.revision !== input.revision) return "STALE_VERSION";
  if (["CHECKING", "DELIVERED", "CANCELLED", "RUNNING"].includes(task.status)) return "TASK_LOCKED";
  let sessionId = task.sessionId;
  let stage = task.stage;
  let checkRun: string | null = null;
  let advance = false;
  const final = stage === (task.spec.stages?.length ?? 1);
  if (input.action === "run") {
    if (task.status === "SCHEDULED" && !scheduled) return "TASK_SCHEDULED";
    if (task.spec.maxRuns && task.count >= task.spec.maxRuns) return "BUDGET_EXHAUSTED";
    if (task.status === "REVIEW") return "REVIEW_REQUIRED";
    if (sessionId && input.ref) return "SESSION_BOUND";
    if (!sessionId && (target === undefined || (target?.ref ?? null) !== (input.ref ?? null)))
      return "TARGET_UNAVAILABLE";
    const { goal, inputVersion, deliverable, criteria } = task.spec;
    const text = prompt.shape.text.parse(
      `目标：${goal}\n输入版本：${inputVersion}\n交付物：${deliverable}\n验收标准：${criteria}\n本轮指令：${input.instruction}`,
    );
    const result = await admit(tx, actor, sessionId ?? target ?? null, {
      key: randomUUID(),
      text,
      files: [],
    });
    if (!result || typeof result === "string") return result ?? undefined;
    sessionId = result.data.sessionId;
    if (final && task.spec.autoAccept) checkRun = result.data.id;
    await tx.execute(
      sql`INSERT INTO task_runs(task_id,ordinal,run_id,instruction,stage,scheduled) VALUES(${id},${task.count + 1},${result.data.id},${input.instruction},${stage},${scheduled})`,
    );
  } else if (input.action !== "cancel") {
    if (task.status !== "REVIEW" || task.attempts[0]?.id !== input.runId) return "STALE_DELIVERY";
    if (input.action === "accept" && !final) {
      stage++;
      advance = true;
    }
    await tx.execute(sql`UPDATE task_runs SET decision=${input.action},note=${input.note},reviewed_at=now()
 WHERE task_id=${id} AND run_id=${input.runId}`);
  }
  await tx.execute(
    sql`UPDATE tasks SET revision=revision+1,updated_at=now(),stage=${stage},dispatch_error=NULL,
 due_at=CASE WHEN ${advance} THEN now() END,check_run=${checkRun},session_id=${sessionId},cancellation=${input.action === "cancel" ? input.note : null} WHERE id=${id}`,
  );
  await tx.execute(
    sql`INSERT INTO task_receipts(task_id,request_key,request) VALUES (${id},${key},${body}::jsonb)`,
  );
  return { id };
}

// Select one transition. Its lock, Run admission and removal from the queue commit together.
export function tickTask(enabled: (actor: Identity) => boolean) {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute<{
      id: string;
      tenantId: string;
      ownerId: string;
      check_run: string | null;
    }>(sql`
 SELECT t.id,t.tenant_id AS "tenantId",t.owner_id AS "ownerId",t.check_run
 FROM tasks t LEFT JOIN runs r ON r.id=t.check_run
 WHERE t.due_at<=now() OR (t.check_run IS NOT NULL AND r.status<>'RUNNING')
 ORDER BY t.updated_at,t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED`);
    if (!row) return;
    const { id, tenantId, ownerId, check_run } = row;
    const actor = { tenantId, ownerId };
    const task = await detail(actor, id, tx);
    if (!task) throw Error("Missing locked task");
    if (check_run) {
      if (task.status !== "CHECKING" || !enabled(actor)) {
        await tx.execute(sql`UPDATE tasks SET check_run=NULL WHERE id=${id}`);
        return;
      }
      const expected = task.spec.autoAccept;
      if (!expected || task.attempts[0]?.id !== check_run)
        throw Error("Invalid verification target");
      const [match] = await tx.execute(sql`SELECT 1 FROM runs r
     WHERE r.id=${check_run} AND r."sessionId"=${task.sessionId} AND r.status='SUCCEEDED'
     AND jsonb_array_length(r.files)=1 AND r.files->0->>'kind'='output'
     AND r.files->0->>'name'=${expected.name} AND r.files->0->>'sha256'=${expected.sha256}`);
      await tx.execute(sql`UPDATE task_runs SET verification=${match ? "matched" : "mismatch"},
     decision=${match ? "accept" : null},note=${match ? "自动验收通过 · 文件名与 SHA-256 一致" : null},
     reviewed_at=CASE WHEN ${Boolean(match)} THEN now() END
     WHERE task_id=${id} AND run_id=${check_run}`);
      await tx.execute(
        sql`UPDATE tasks SET check_run=NULL,revision=revision+1,updated_at=now() WHERE id=${id}`,
      );
      return;
    }
    const instruction = task.spec.stages?.[task.stage - 1];
    if (!instruction || !task.sessionId || task.status !== "SCHEDULED")
      throw Error("Invalid scheduled task");
    const result = enabled(actor)
      ? await applyTask(
          tx,
          actor,
          id,
          randomUUID(),
          { action: "run", revision: task.revision, instruction },
          null,
          true,
        )
      : "OWNER_DISABLED";
    if (!result || typeof result === "string") {
      await tx.execute(
        sql`UPDATE tasks SET due_at=NULL,dispatch_error=${result ?? "SESSION_UNAVAILABLE"},revision=revision+1,updated_at=now() WHERE id=${id}`,
      );
    }
  });
}
