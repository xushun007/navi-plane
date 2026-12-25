import { type Identity, session } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { WorkspaceRef } from "../../domain/workspace.ts";
import { db } from "./database.ts";
import { visible } from "./guards.ts";

export async function getWorkspace(actor: Identity, id: string) {
  const [row] = await db.execute<WorkspaceRef & { running: boolean; target: unknown }>(sql`
    SELECT s.id AS "sessionId",s.workspace_version AS "workspaceVersion",s.work_checkpoint AS "workCheckpoint",s.target,
      (coalesce(s.sandbox_until > clock_timestamp(),false) OR EXISTS (SELECT FROM runs WHERE "sessionId"=s.id AND status='RUNNING')) AS running
    FROM sessions s WHERE s.id=${id} AND ${visible(actor)}`);
  if (!row) return;
  const { target, running, ...ref } = row;
  const bound = session.shape.target.parse(target);
  if (bound?.sandbox || bound?.agent?.tools.includes("bash")) return { ref, running };
}

// Stage immutable files outside the transaction. Compare pointers after locking the
// session, then use a fresh snapshot to observe any submit that won the lock.
export async function commitWorkspace(actor: Identity, ref: WorkspaceRef, checkpoint: string) {
  return db.transaction(async (tx) => {
    const [current] = await tx.execute(sql`
      SELECT s.id FROM sessions s WHERE s.id=${ref.sessionId} AND ${visible(actor)}
      AND s.workspace_version IS NOT DISTINCT FROM ${ref.workspaceVersion}
      AND s.work_checkpoint IS NOT DISTINCT FROM ${ref.workCheckpoint} FOR UPDATE`);
    if (!current) return "STALE_VERSION";
    const [saved] = await tx.execute(sql`
      UPDATE sessions SET work_checkpoint=${checkpoint},updated=now()
      WHERE id=${ref.sessionId} AND (sandbox_until IS NULL OR sandbox_until<=clock_timestamp()) AND NOT EXISTS (
        SELECT FROM runs WHERE "sessionId"=${ref.sessionId} AND status='RUNNING'
      ) RETURNING id`);
    if (!saved) return "SESSION_BUSY";
  });
}
