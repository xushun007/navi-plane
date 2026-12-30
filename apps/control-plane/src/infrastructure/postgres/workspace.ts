import type { Identity as Principal } from "@navi/protocol/public";
import { session } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { WorkspaceRef } from "../../domain/workspace.ts";
import { db } from "./database.ts";
import { visible } from "./guards.ts";
import { archived, describeWorkspace, inactive } from "./workspace-catalog.ts";
export async function getWorkspace(actor: Principal, id: string) {
  const [row] = await db.execute<
    WorkspaceRef & { running: boolean; target: unknown; metadata: Record<string, unknown> | null }
  >(sql`
    SELECT (SELECT to_jsonb(w) FROM workspaces w WHERE w.id=s.workspace_id AND w.tenant_id=s.tenant_id AND w.owner_id=s.owner_id) AS metadata,s.id AS "sessionId",current.workspace_version AS "workspaceVersion",current.work_checkpoint AS "workCheckpoint",s.target,
      (current.sandbox_writer IS NOT NULL OR current.sandbox->'pending' IS NOT NULL OR coalesce(current.sandbox_until > clock_timestamp(),false) OR EXISTS (SELECT FROM runs WHERE "sessionId"=current.id AND status='RUNNING')) AS running
    FROM sessions s JOIN sessions current ON current.id=coalesce((SELECT session_id FROM workspaces WHERE id=s.workspace_id),s.id) AND current.owner_id=s.owner_id AND current.tenant_id=s.tenant_id WHERE s.id=${id} AND ${visible(actor)}`);
  if (!row) return;
  const { metadata, target, running, ...ref } = row;
  const bound = session.shape.target.parse(target);
  if (bound?.sandbox || bound?.agent?.tools.includes("bash"))
    return {
      ref,
      storage: { ...ref, sessionId: String(metadata?.storage_key ?? id) },
      running,
      workspace: metadata ? describeWorkspace(metadata) : undefined,
    };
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
    if (await inactive(tx, ref.sessionId)) return "WORKSPACE_INACTIVE";
    if (await archived(tx, ref.sessionId)) return "WORKSPACE_ARCHIVED";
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
    sessionId: string;
  }>(sql`
 SELECT coalesce((SELECT storage_key FROM workspaces WHERE id=s.workspace_id),s.id) AS "sessionId",r.work_base AS "workspaceVersion",r.work_start AS "workCheckpoint",r.work_end AS "end"
 FROM sessions s JOIN runs r ON s.id=r."sessionId"
 WHERE s.id=${sessionId} AND r.id=${runId} AND r.status<>'RUNNING' AND r.work_end IS NOT NULL AND ${visible(actor)}`);
  if (row) {
    const { end, ...start } = row;
    return { before: start, end };
  }
}
