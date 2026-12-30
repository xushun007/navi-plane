import { randomUUID } from "node:crypto";
import {
  builtinPolicy,
  canAdvise,
  type Identity,
  readAdvice,
  type Target,
  type TaskAction,
  type TaskSpec,
  taskDetail,
  taskPage,
  type Upload,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { checkResult } from "../../domain/task-result.ts";
import { taskInput } from "./artifact-queries.ts";
import { db, type Transaction } from "./database.ts";
import { ownedBy, visible } from "./guards.ts";
import { ownsProject } from "./project-catalog.ts";
import { admit } from "./submission.ts";
import { requestAdvice } from "./task-advice.ts";
import { taskMessage } from "./task-message.ts";

// Immutable edges point only to existing tasks. A stage approval is not a delivery.
const dependencies = sql`LEFT JOIN LATERAL (
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'goal',p.spec->>'goal','state',p.state)),'[]'::jsonb) AS items,
 bool_or(p.state='cancelled') AS cancelled,bool_or(p.state<>'delivered') AS waiting
 FROM (
 SELECT d.id,d.spec,CASE WHEN d.cancellation IS NOT NULL THEN 'cancelled'
 WHEN d.due_at IS NULL AND d.dispatch_error IS NULL AND a.stage=d.stage AND a.decision='accept' THEN 'delivered'
 ELSE 'waiting' END AS state
 FROM jsonb_array_elements_text(t.spec->'dependsOn') refs(id)
 LEFT JOIN tasks d ON d.id=refs.id::uuid AND d.tenant_id=t.tenant_id AND d.owner_id=t.owner_id
 LEFT JOIN LATERAL (SELECT stage,decision FROM task_runs WHERE task_id=d.id ORDER BY ordinal DESC LIMIT 1) a ON true
 ) p
 ) deps ON true`;

// Compare decimal charges in PostgreSQL before converting totals for display.
const budget = sql`(SELECT jsonb_build_object('tokens',tokens,'amount',amount,'reason',
 CASE WHEN t.spec ? 'maxTokens' AND missing THEN 'USAGE_UNKNOWN'
 WHEN tokens >= (t.spec->>'maxTokens')::numeric THEN 'TOKEN_LIMIT'
 WHEN t.spec ? 'maxCost' AND (missing OR unpriced) THEN 'COST_UNKNOWN'
 WHEN amount >= (t.spec#>>'{maxCost,amount}')::numeric THEN 'COST_LIMIT' END)
 FROM (SELECT
 coalesce(sum((usage->>'input')::numeric+(usage->>'output')::numeric+(usage->>'read')::numeric+(usage->>'write')::numeric),0) tokens,
 coalesce(sum((usage#>>'{cost,amount}')::numeric) FILTER(WHERE usage#>>'{cost,currency}'=t.spec#>>'{maxCost,currency}'),0) amount,
 bool_or(EXISTS (SELECT 1 FROM unnest(ARRAY['input','output','read','write']) AS field(k)
   WHERE usage->>k IS NULL OR (usage->>k)::numeric < (x.context->'modelProgress'->>k)::numeric)) missing,
 bool_or(usage#>>'{cost,amount}' IS NULL OR usage#>>'{cost,currency}' IS DISTINCT FROM t.spec#>>'{maxCost,currency}') unpriced
 FROM (SELECT run_id FROM task_runs WHERE task_id=t.id UNION ALL SELECT run_id FROM task_advice WHERE task_id=t.id) a JOIN runs x ON x.id=a.run_id WHERE x.status<>'RUNNING'
 AND (x.dispatched OR x.status='SUCCEEDED' OR x.usage IS NOT NULL)) totals) AS budget`;
const projection = sql`t.id,CASE WHEN t.session_id IS NULL THEN assigned.target ELSE bound.target END AS executor,CASE WHEN t.active_plan IS NULL THEN t.spec ELSE jsonb_set(t.spec,'{stages}',t.active_plan) END AS spec,t.session_id AS "sessionId",w.id AS "workspaceId",t.revision,t.cancellation,t.stage,t.due_at::text AS "dueAt",deps.items AS prerequisites,CASE WHEN deps.cancelled THEN 'DEPENDENCY_CANCELLED' ELSE t.dispatch_error END AS "dispatchError",
 t.updated_at::text AS updated,coalesce(last_run.ordinal,0) AS count,
 CASE WHEN t.cancellation IS NOT NULL THEN 'CANCELLED'
 WHEN EXISTS(SELECT FROM task_advice adv JOIN runs ar ON ar.id=adv.run_id WHERE adv.task_id=t.id AND ar.status='RUNNING') THEN 'ADVISING'
 WHEN deps.cancelled THEN 'BLOCKED'
 WHEN deps.waiting THEN 'WAITING'
 WHEN t.dispatch_error IS NOT NULL THEN 'BLOCKED'
 WHEN t.due_at IS NOT NULL THEN 'SCHEDULED'
 WHEN r.status='SUCCEEDED' AND t.check_run=r.id THEN 'CHECKING'
 WHEN last_run.ordinal IS NULL THEN 'DRAFT'
 WHEN last_run.decision='accept' THEN 'DELIVERED'
 WHEN last_run.decision='reject' THEN 'CHANGES'
 WHEN r.status='RUNNING' THEN 'RUNNING'
 WHEN r.status='SUCCEEDED' THEN 'REVIEW'
 ELSE 'BLOCKED' END AS status`;
const source = sql`FROM tasks t
 LEFT JOIN sessions bound ON bound.id=t.session_id AND bound.tenant_id=t.tenant_id AND bound.owner_id=t.owner_id
 LEFT JOIN LATERAL (SELECT target FROM task_assignments WHERE task_id=t.id ORDER BY revision DESC LIMIT 1) assigned ON t.session_id IS NULL
 LEFT JOIN workspaces w ON w.session_id=t.session_id
 AND w.tenant_id=t.tenant_id AND w.owner_id=t.owner_id
 LEFT JOIN LATERAL (SELECT * FROM task_runs WHERE task_id=t.id ORDER BY ordinal DESC LIMIT 1) last_run ON true
 LEFT JOIN runs r ON r.id=last_run.run_id ${dependencies}`;

export async function tasks(actor: Identity, before?: string) {
  const rows = await db.execute(sql`SELECT ${projection} ${source} WHERE ${ownedBy(actor, "t")}
 ${before ? sql`AND (t.created_at,t.id)<(SELECT t.created_at,t.id FROM tasks t WHERE t.id=${before} AND ${ownedBy(actor, "t")})` : sql``}
 ORDER BY t.created_at DESC,t.id DESC LIMIT 31`);
  return taskPage.parse({ items: rows.slice(0, 30), more: rows.length > 30 });
}

async function detail(actor: Identity, id: string, tx: Transaction | typeof db) {
  const [row] = await tx.execute(sql`SELECT ${projection},${budget},
 CASE WHEN t.spec ? 'resultSchema' AND r.status='SUCCEEDED' AND r."sessionId"=t.session_id
 AND octet_length(r.answer)<=65536 THEN r.answer END AS result_answer,
 (SELECT jsonb_build_object('id',p.id,'goal',p.spec->>'goal') FROM tasks p
 WHERE p.id=t.parent_id AND p.tenant_id=t.tenant_id AND p.owner_id=t.owner_id) AS parent,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'goal',c.spec->>'goal','state',
 CASE WHEN c.cancellation IS NOT NULL THEN 'cancelled'
 WHEN c.due_at IS NULL AND c.dispatch_error IS NULL AND last.stage=c.stage AND last.decision='accept' THEN 'delivered'
 ELSE 'open' END) ORDER BY c.created_at,c.id),'[]'::jsonb)
 FROM tasks c LEFT JOIN LATERAL (SELECT stage,decision FROM task_runs WHERE task_id=c.id ORDER BY ordinal DESC LIMIT 1) last ON true
 WHERE c.parent_id=t.id AND c.tenant_id=t.tenant_id AND c.owner_id=t.owner_id) AS children,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('revision',h.revision,'at',h.assigned_at,'target',h.target) ORDER BY h.revision DESC),'[]'::jsonb)
 FROM task_assignments h WHERE h.task_id=t.id) AS assignments,
 (SELECT coalesce(jsonb_agg(f),'[]'::jsonb) FROM jsonb_array_elements(r.files) f
 WHERE r."sessionId"=t.session_id AND r.status='SUCCEEDED' AND f->>'kind'='output') AS outputs,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'sessionId',s.id,'status',x.status,'revision',a.revision,
 'answer',CASE WHEN x.status='SUCCEEDED' THEN x.answer ELSE '' END,'purpose',a.purpose,'subject',a.subject,
 'includedLogs',a.included_logs,'evidence',a.evidence,'advisor',s.target#>>'{agent,name}','applied',a.applied_plan) ORDER BY a.revision DESC),'[]'::jsonb)
 FROM task_advice a JOIN runs x ON x.id=a.run_id JOIN sessions s ON s.id=x."sessionId"
 WHERE a.task_id=t.id AND s.tenant_id=t.tenant_id AND s.owner_id=t.owner_id) AS advice,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'started',x.started,'status',x.status,'runtimeId',x."runtimeId",'failure',x.failure,'finished',x.finished,
 'outputs',CASE WHEN x.status='SUCCEEDED' THEN jsonb_path_query_array(x.files,'$[*] ? (@.kind == "output")') ELSE '[]'::jsonb END,
 'verificationSkipped',CASE WHEN a.verification_owner_disabled_at IS NOT NULL THEN
 jsonb_build_object('reason','OWNER_DISABLED','at',a.verification_owner_disabled_at) END,
 'stage',a.stage,'scheduled',a.scheduled,'correctionOf',a.correction_of,'verification',a.verification,'instruction',a.instruction,'decision',a.decision,'note',a.note,'reviewedAt',a.reviewed_at)
 ORDER BY a.ordinal DESC),'[]'::jsonb)
 FROM task_runs a JOIN runs x ON x.id=a.run_id AND x."sessionId"=t.session_id
 WHERE a.task_id=t.id) AS attempts ${source} WHERE t.id=${id} AND ${ownedBy(actor, "t")}`);
  if (!row) return;
  const task = taskDetail.parse(row);
  const latest = task.attempts[0];
  if (
    task.spec.resultSchema &&
    latest?.status === "SUCCEEDED" &&
    latest.stage === (task.spec.stages?.length ?? 1)
  ) {
    task.result = checkResult(
      latest.id,
      task.spec.resultSchema,
      typeof row.result_answer === "string" ? row.result_answer : null,
    );
  }
  return task;
}
export const getTask = (actor: Identity, id: string) => detail(actor, id, db);

export function createTask(actor: Identity, key: string, spec: TaskSpec, target?: Target) {
  return db.transaction(async (tx) => {
    if (spec.sessionId) {
      const [session] = await tx.execute(
        sql`SELECT project_id FROM sessions s WHERE s.id=${spec.sessionId} AND ${visible(actor)}`,
      );
      if (!session || (spec.projectId && spec.projectId !== session.project_id)) return;
      if (session.project_id) spec = { ...spec, projectId: String(session.project_id) };
    } else if (spec.projectId && !(await ownsProject(tx, actor, spec.projectId))) return;
    if (spec.parentId) {
      const [parent] = await tx.execute(
        sql`SELECT id FROM tasks t WHERE t.id=${spec.parentId} AND ${ownedBy(actor, "t")}`,
      );
      if (!parent) return;
    }
    if (spec.dependsOn) {
      const rows = await tx.execute(
        sql`SELECT id FROM tasks t WHERE ${ownedBy(actor, "t")} AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(spec.dependsOn)}::jsonb))`,
      );
      if (rows.length !== spec.dependsOn.length) return;
    }
    const body = JSON.stringify(spec);
    if (spec.assigneeRef && (!target?.agent || target.ref !== spec.assigneeRef)) {
      // A successful create can be retried after the assigned runtime went offline.
      const [prior] = await tx.execute<{ id: string; matches: boolean }>(
        sql`SELECT id,spec=${body}::jsonb AS matches FROM tasks t WHERE ${ownedBy(actor, "t")} AND creation_key=${key}`,
      );
      return prior ? (prior.matches ? { id: prior.id } : "KEY_CONFLICT") : "TARGET_UNAVAILABLE";
    }
    const [row] = await tx.execute<{
      id: string;
      matches: boolean;
    }>(sql`INSERT INTO tasks(tenant_id,owner_id,creation_key,spec,session_id,due_at,parent_id)
 VALUES(${actor.tenantId},${actor.ownerId},${key},${body}::jsonb,${spec.sessionId ?? null},${spec.startAt ?? null},${spec.parentId ?? null})
 ON CONFLICT(tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key
 RETURNING id,spec=${body}::jsonb AS matches`);
    if (!row.matches) return "KEY_CONFLICT";
    if (spec.assigneeRef)
      await tx.execute(sql`INSERT INTO task_assignments(task_id,revision,target)
    VALUES(${row.id},0,${JSON.stringify(target)}::jsonb) ON CONFLICT DO NOTHING`);
    return { id: row.id };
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
  correctionOf?: string,
) {
  // Lock the task before reading the version. Ordinary submissions never lock tasks.
  const [lock] = await tx.execute(
    sql`SELECT id FROM tasks t WHERE t.id=${id} AND ${ownedBy(actor, "t")} FOR UPDATE`,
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
  if (["ADVISING", "CHECKING", "DELIVERED", "CANCELLED", "RUNNING"].includes(task.status))
    return "TASK_LOCKED";
  if (input.action === "assign") {
    if (task.sessionId) return "SESSION_BOUND";
    if (!input.ref && task.dueAt) return "ASSIGNMENT_REQUIRED";
    if (input.ref && (!target?.agent || input.ref !== target.ref)) return "TARGET_UNAVAILABLE";
    await tx.execute(
      sql`INSERT INTO task_assignments(task_id,revision,target) VALUES(${id},${task.revision + 1},${input.ref ? JSON.stringify(target) : null}::jsonb)`,
    );
    await tx.execute(sql`UPDATE tasks SET revision=revision+1,updated_at=now() WHERE id=${id}`);
    await tx.execute(
      sql`INSERT INTO task_receipts(task_id,request_key,request) VALUES(${id},${key},${body}::jsonb)`,
    );
    return { id };
  }
  let sessionId = task.sessionId;
  let stage = task.stage;
  let checkRun: string | null = null;
  let advance = false;
  const final = stage === (task.spec.stages?.length ?? 1);
  const remaining =
    task.spec.maxRuns === undefined
      ? Infinity
      : task.spec.maxRuns - task.count - task.advice.length;
  if (input.action === "advise" || input.action === "adopt") {
    if (
      ["SCHEDULED", "WAITING"].includes(task.status) ||
      task.dispatchError === "DEPENDENCY_CANCELLED"
    )
      return "TASK_LOCKED";
    if (input.action === "advise") {
      if ((input.purpose === "assess") !== (task.status === "REVIEW")) return "INVALID_PURPOSE";
      if (input.purpose === "plan" && task.spec.stageChecks?.some((c) => c.stage >= stage))
        return "FIXED_CHECKS";
      if (task.budget.reason) return task.budget.reason;
      if (remaining <= (input.purpose === "plan" ? 1 : 0)) return "BUDGET_EXHAUSTED";
      if (!target || target.ref !== input.ref || !canAdvise(target)) return "TARGET_UNAVAILABLE";
      const problem = await requestAdvice(
        tx,
        actor,
        task,
        input.purpose,
        target,
        input.outputIds,
        input.includeLogs,
      );
      if (problem) return problem;
    } else {
      const latest = task.advice[0];
      if (
        !latest ||
        latest.id !== input.runId ||
        latest.revision !== task.revision ||
        latest.purpose !== "plan" ||
        latest.status !== "SUCCEEDED" ||
        !readAdvice("plan", latest.answer)
      )
        return "STALE_PLAN";
      if (task.spec.stageChecks?.some((c) => c.stage >= stage)) return "FIXED_CHECKS";
      if (input.stages.length > remaining) return "BUDGET_EXHAUSTED";
      const updated = [...(task.spec.stages ?? []).slice(0, stage - 1), ...input.stages];
      await tx.execute(
        sql`UPDATE task_advice SET applied_plan=${JSON.stringify(updated)}::jsonb WHERE task_id=${id} AND run_id=${latest.id}`,
      );
      await tx.execute(
        sql`UPDATE tasks SET active_plan=${JSON.stringify(updated)}::jsonb WHERE id=${id}`,
      );
    }
    await tx.execute(sql`UPDATE tasks SET revision=revision+1,updated_at=now() WHERE id=${id}`);
    await tx.execute(
      sql`INSERT INTO task_receipts(task_id,request_key,request) VALUES (${id},${key},${body}::jsonb)`,
    );
    return { id };
  }
  if (input.action === "run") {
    if (task.prerequisites.some((d) => d.state !== "delivered")) return "DEPENDENCY_PENDING";
    if (task.budget.reason) return task.budget.reason;
    if (task.status === "SCHEDULED" && !scheduled) return "TASK_SCHEDULED";
    if (remaining <= 0) return "BUDGET_EXHAUSTED";
    if (correctionOf) {
      const previous = task.attempts[0];
      if (
        !scheduled ||
        task.status !== "REVIEW" ||
        previous?.id !== correctionOf ||
        previous.verification !== "mismatch" ||
        previous.stage !== stage ||
        !sessionId ||
        input.continueFrom
      )
        return "STALE_DELIVERY";
    } else if (task.status === "REVIEW") return "REVIEW_REQUIRED";
    if (sessionId && input.ref) return "SESSION_BOUND";
    if (!sessionId && task.executor) {
      if (input.ref && input.ref !== task.executor.ref) return "ASSIGNMENT_CHANGED";
      // Pin the immutable registered version even when no matching runtime is online.
      target = task.executor;
    } else if (
      !sessionId &&
      (target === undefined || (target?.ref ?? null) !== (input.ref ?? null))
    )
      return "TARGET_UNAVAILABLE";
    if (task.spec.inputRepository) {
      const executor = sessionId ? task.executor : target;
      if (!executor || executor.cloud || !builtinPolicy(executor, false, false).bash)
        return "SOURCE_UNSUPPORTED";
    }
    const text = taskMessage(task, input);
    if (
      input.continueFrom &&
      (scheduled ||
        task.status !== "BLOCKED" ||
        task.attempts[0]?.id !== input.continueFrom ||
        task.attempts[0].stage !== stage ||
        !["INTERRUPTED", "FAILED", "CANCELLED"].includes(task.attempts[0].status))
    )
      return "STALE_CONTINUATION";
    // Recheck on every attempt, including scheduler and correction paths.
    const files: Upload[] = [];
    const source = task.spec.inputArtifact;
    if (source) {
      const file = await taskInput(
        tx,
        actor,
        source.sessionId,
        source.fileId,
        task.spec.inputVersion,
      );
      if (!file) return "INVALID_TASK_INPUT";
      files.push(file);
    }
    const result = await admit(tx, actor, sessionId ?? target ?? null, {
      projectId: task.spec.projectId,
      key: randomUUID(),
      continueFrom: input.continueFrom,
      correctionOf,
      taskRun: true,
      taskRecovery: Boolean(input.continueFrom),
      text,
      files,
    });
    if (!result || typeof result === "string") return result ?? undefined;
    sessionId = result.data.sessionId;
    if (final ? task.spec.autoAccept : task.spec.stageChecks?.some((c) => c.stage === stage))
      checkRun = result.data.id;
    await tx.execute(
      sql`INSERT INTO task_runs(task_id,ordinal,run_id,instruction,stage,scheduled,correction_of) VALUES(${id},${task.count + 1},${result.data.id},${input.instruction},${stage},${scheduled},${correctionOf ?? null})`,
    );
  } else if (input.action !== "cancel") {
    if (task.status !== "REVIEW" || task.attempts[0]?.id !== input.runId) return "STALE_DELIVERY";
    if (
      input.action === "accept" &&
      final &&
      task.spec.resultSchema &&
      (task.result?.status !== "valid" || task.result.runId !== input.runId)
    )
      return "INVALID_TASK_RESULT";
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

function correctionInstruction(
  outputs: { name: string }[],
  expected: { name: string; sha256: string },
) {
  const issue =
    outputs.length !== 1
      ? "输出数量不符"
      : outputs[0].name !== expected.name
        ? "文件名不符"
        : "内容摘要不符";
  const base = `${issue}。仅修正上轮交付，勿重复外部操作。唯一文件：${expected.name}`;
  const digest = `，预期 SHA-256：${expected.sha256}`;
  return base.length + digest.length <= 160 ? base + digest : base;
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
 FROM tasks t LEFT JOIN runs r ON r.id=t.check_run ${dependencies}
 WHERE (t.due_at<=now() AND deps.waiting IS NOT TRUE) OR (t.check_run IS NOT NULL AND r.status<>'RUNNING')
 ORDER BY t.updated_at,t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED`);
    if (!row) return false;
    const { id, tenantId, ownerId, check_run } = row;
    const actor = { tenantId, ownerId };
    const task = await detail(actor, id, tx);
    if (!task) throw Error("Missing locked task");
    if (check_run) {
      if (task.status !== "CHECKING") {
        await tx.execute(sql`UPDATE tasks SET check_run=NULL WHERE id=${id}`);
        return true;
      }
      const intermediate = task.stage < (task.spec.stages?.length ?? 1);
      const expected = intermediate
        ? task.spec.stageChecks?.find((c) => c.stage === task.stage)
        : task.spec.autoAccept;
      if (!expected || task.attempts[0]?.id !== check_run)
        throw Error("Invalid verification target");
      if (!enabled(actor)) {
        await tx.execute(sql`UPDATE task_runs SET verification_owner_disabled_at=now()
          WHERE task_id=${id} AND run_id=${check_run}`);
        await tx.execute(sql`UPDATE tasks SET check_run=NULL,revision=revision+1,updated_at=now()
          WHERE id=${id}`);
        await tx.execute(
          sql`SELECT publish_task_event(t,'task.review',${check_run}) FROM tasks t WHERE id=${id}`,
        );
        return true;
      }
      const [match] = await tx.execute(sql`SELECT 1 FROM runs r
     WHERE r.id=${check_run} AND r."sessionId"=${task.sessionId} AND r.status='SUCCEEDED'
     AND jsonb_array_length(r.files)=1 AND r.files->0->>'kind'='output'
     AND r.files->0->>'name'=${expected.name} AND r.files->0->>'sha256'=${expected.sha256}`);
      await tx.execute(sql`UPDATE task_runs SET verification=${match ? "matched" : "mismatch"},
     decision=${match ? "accept" : null},note=${match ? "自动验收通过 · 文件名与 SHA-256 一致" : null},
     reviewed_at=CASE WHEN ${Boolean(match)} THEN now() END
     WHERE task_id=${id} AND run_id=${check_run}`);
      await tx.execute(
        sql`UPDATE tasks SET check_run=NULL,stage=stage+${match && intermediate ? 1 : 0}::int,
          due_at=CASE WHEN ${Boolean(match && intermediate)} THEN now() END,revision=revision+1,updated_at=now() WHERE id=${id}`,
      );
      // Keep the mismatch reviewable if the correction cannot be admitted.
      // Reserve one run per subsequent stage. Only committed corrections consume the cap.
      if (
        !match &&
        task.spec.maxCorrections &&
        task.attempts.filter((a) => a.correctionOf).length < task.spec.maxCorrections &&
        (task.spec.maxRuns ?? Infinity) - task.count - task.advice.length >
          (task.spec.stages?.length ?? 1) - task.stage
      ) {
        await applyTask(
          tx,
          actor,
          id,
          randomUUID(),
          {
            action: "run",
            revision: task.revision + 1,
            instruction: correctionInstruction(task.outputs, expected),
          },
          null,
          true,
          check_run,
        );
      }
      // An admitted correction increments revision again and emits its own
      // start event. Never advertise a transient review that cannot be acted on.
      const kind = !match ? "task.review" : intermediate ? "task.advanced" : "task.delivered";
      await tx.execute(sql`SELECT publish_task_event(t,${kind},${check_run}) FROM tasks t
        WHERE id=${id} AND revision=${task.revision + 1}`);
      return true;
    }
    const instruction = task.spec.stages?.[task.stage - 1];
    if (!instruction || (!task.sessionId && !task.executor?.agent) || task.status !== "SCHEDULED")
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
      await tx.execute(
        sql`SELECT publish_task_event(t,'task.blocked') FROM tasks t WHERE id=${id}`,
      );
    }
    return true;
  });
}
