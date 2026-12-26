import { createHash } from "node:crypto";
import type { Identity as Principal } from "@navi/protocol/public";
import { session } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible } from "./guards.ts";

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
