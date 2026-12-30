import {
  gitEligible,
  type Identity,
  type ScheduledImpact,
  type Session,
  session,
  type Target,
  target,
  type WorkspaceGit,
  workspaceInfo,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { ownedBy, visible } from "./guards.ts";
import { ownsProject } from "./project-catalog.ts";
import { snapshotSkills } from "./skills.ts";

export function cloudWorkspace(selected: Target) {
  return !!(selected?.cloud && (selected.sandbox || selected.agent?.tools.includes("bash")));
}
export function describeWorkspace(row: Record<string, unknown>) {
  const selected = target.parse(row.target);
  return workspaceInfo.parse({
    id: row.id,
    ref: selected?.ref,
    sessionId: row.session_id ?? undefined,
    status: row.status,
    git: row.git ?? undefined,
    ...(selected?.cloud?.storage && { storage: selected.cloud.storage }),
    ...(selected?.cloud?.workRoot && { workRoot: selected.cloud.workRoot }),
    gitEligible: gitEligible(selected),
  });
}
export async function listWorkspaces(actor: Identity, id?: string) {
  const rows = await db.execute(
    sql`SELECT * FROM workspaces WHERE ${ownedBy(actor)} ${id ? sql`AND id=${id}` : sql``} ORDER BY created_at DESC,id`,
  );
  return rows.map(describeWorkspace);
}
export async function createWorkspace(
  actor: Identity,
  selected: NonNullable<Target>,
  git?: WorkspaceGit,
) {
  if (!cloudWorkspace(selected) || (git && !gitEligible(selected))) return;
  const [row] = await db.execute(sql`INSERT INTO workspaces(tenant_id,owner_id,target,git)
 VALUES (${actor.tenantId},${actor.ownerId},${JSON.stringify(selected)}::jsonb,${git ? JSON.stringify(git) : null}::jsonb) RETURNING *`);
  return describeWorkspace(row);
}
export async function bindCloudSession(
  tx: Transaction,
  actor: Identity,
  id: string,
  selected: Target,
) {
  if (!cloudWorkspace(selected)) return;
  const [bound] =
    await tx.execute(sql`INSERT INTO workspaces(tenant_id,owner_id,target,session_id,storage_key)
 SELECT ${actor.tenantId},${actor.ownerId},${JSON.stringify(selected)}::jsonb,${id},${id}
 WHERE EXISTS (SELECT FROM sessions WHERE id=${id} AND workspace_id IS NULL)
 ON CONFLICT(session_id) DO NOTHING RETURNING id`);
  if (bound) await tx.execute(sql`UPDATE sessions SET workspace_id=${bound.id} WHERE id=${id}`);
}
async function insertSession(
  tx: Transaction,
  actor: Identity,
  selected: Target,
  projectId?: string,
) {
  return session.parse(
    (
      await tx.execute(
        sql`INSERT INTO sessions(tenant_id,owner_id,title,target,project_id,personal_skills) VALUES (${actor.tenantId},${actor.ownerId},'新会话',${selected ? JSON.stringify(selected) : null}::jsonb,${projectId ?? null},${snapshotSkills(actor, selected)}) RETURNING *, project_id AS "projectId",personal_skills AS "personalSkills"`,
      )
    )[0],
  );
}
export function createSession(actor: Identity, selected: Target): Promise<Session>;
export function createSession(
  actor: Identity,
  selected: Target,
  projectId: string | undefined,
): Promise<Session | undefined>;
export function createSession(actor: Identity, selected: Target, projectId?: string) {
  return db.transaction(async (tx) => {
    if (projectId && !(await ownsProject(tx, actor, projectId))) return;
    const created = await insertSession(tx, actor, selected, projectId);
    await bindCloudSession(tx, actor, created.id, selected);
    return created;
  });
}

// Admission already owns the session lock. Never take a second row lock here.
export async function archived(tx: Transaction, id: string) {
  return !!(
    await tx.execute(sql`SELECT 1 FROM workspaces WHERE session_id=${id} AND status='archived'`)
  )[0];
}

export function changeWorkspace(
  actor: Identity,
  id: string,
  action: "archive" | "resume" | "sessions" | WorkspaceGit,
  swap?: {
    fromSessionId: string;
    requestId: string;
    sessionId?: string;
    acknowledged?: ScheduledImpact;
  },
) {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute(
      sql`SELECT * FROM workspaces WHERE id=${id} AND ${ownedBy(actor)} FOR UPDATE`,
    );
    if (!row) return;
    const info = describeWorkspace(row);
    if (swap) {
      if (info.status === "archived") return "WORKSPACE_ARCHIVED";
      const [prior] = await tx.execute(
        sql`SELECT * FROM workspace_switches WHERE workspace_id=${id} AND request_id=${swap.requestId}`,
      );
      if (prior) {
        if (
          prior.previous_id !== swap.fromSessionId ||
          prior.created !== !swap.sessionId ||
          (swap.sessionId && prior.next_id !== swap.sessionId) ||
          prior.next_id !== info.sessionId
        )
          return "STALE_VERSION";
        swap = undefined;
      } else if (
        !info.sessionId ||
        info.sessionId !== swap.fromSessionId ||
        info.sessionId === swap.sessionId
      )
        return "STALE_VERSION";
    }
    if (action === "sessions" && !swap) {
      if (info.status === "archived") return "WORKSPACE_ARCHIVED";
      if (info.sessionId)
        return session.parse(
          (
            await tx.execute(
              sql`SELECT *,project_id AS "projectId",personal_skills AS "personalSkills" FROM sessions s WHERE id=${info.sessionId} AND ${visible(actor)}`,
            )
          )[0],
        );
      const created = await insertSession(tx, actor, target.parse(row.target));
      await tx.execute(
        sql`UPDATE workspaces SET session_id=${created.id},storage_key=${created.id},updated_at=now() WHERE id=${id}`,
      );
      await tx.execute(sql`UPDATE sessions SET workspace_id=${id} WHERE id=${created.id}`);
      return created;
    }
    if (typeof action === "object") {
      if (info.status === "archived") return "WORKSPACE_ARCHIVED";
      if (!info.gitEligible) return "GIT_UNAVAILABLE";
      if (info.git)
        return JSON.stringify(info.git) === JSON.stringify(action) ? info : "GIT_ALREADY_BOUND";
    } else if (!swap && info.status === (action === "archive" ? "archived" : "active")) return info;
    if (info.sessionId) {
      // Recheck writers in a fresh snapshot after waiting for concurrent admission.
      const [locked] = await tx.execute(
        sql`SELECT id,project_id,sandbox::text AS binding,sandbox_due::text AS due FROM sessions s WHERE id=${info.sessionId} AND ${visible(actor)} FOR UPDATE`,
      );
      if (!locked) return;
      const [busy] = await tx.execute(
        sql`SELECT 1 FROM sessions s WHERE id=${info.sessionId} AND (sandbox_writer IS NOT NULL OR sandbox->'pending' IS NOT NULL OR sandbox_until>clock_timestamp() OR EXISTS (SELECT FROM runs WHERE "sessionId"=s.id AND status='RUNNING'))`,
      );
      if (busy) return "SESSION_BUSY";
      if (swap) {
        const [impact] = await tx.execute<{ count: number; earliest: number }>(sql`
          SELECT count(*)::int AS count, floor(extract(epoch FROM min(due_at))*1000)::float8 AS earliest
          FROM tasks t WHERE t.session_id=${info.sessionId} AND t.due_at IS NOT NULL AND ${ownedBy(actor, "t")}
          HAVING count(*) > 0`);
        if (
          impact &&
          (swap.acknowledged?.count !== impact.count ||
            swap.acknowledged.earliest !== impact.earliest)
        )
          return { code: "SCHEDULED_TASKS", impact };
        const next =
          swap.sessionId ??
          (
            await insertSession(
              tx,
              actor,
              target.parse(row.target),
              typeof locked.project_id === "string" ? locked.project_id : undefined,
            )
          ).id;
        const [member] = await tx.execute(
          sql`SELECT id FROM sessions s WHERE id=${next} AND ${visible(actor)} AND (workspace_id=${id} OR (${!swap.sessionId} AND workspace_id IS NULL)) FOR UPDATE`,
        );
        if (!member) return;
        // Move the unique guest binding without touching its idle or retention clock.
        // Clear expired operation tokens so late replies cannot update the old session.
        await tx.execute(
          sql`UPDATE sessions SET sandbox=NULL,sandbox_due=NULL,sandbox_op=NULL,sandbox_until=NULL WHERE id=${info.sessionId}`,
        );
        // A Claude transcript belongs to one conversation, even when the working tree advances.
        const [saved] = await tx.execute(sql`UPDATE sessions s SET workspace_id=${id},
 transcript_version=CASE WHEN s.harness_state IS NOT NULL THEN coalesce(s.transcript_version,s.workspace_version) END,
 sandbox=${locked.binding}::jsonb,sandbox_due=${locked.due}::timestamptz,
 workspace_version=prev.workspace_version,work_checkpoint=prev.work_checkpoint,updated=now()
 FROM sessions prev WHERE prev.id=${info.sessionId} AND s.id=${next}
 RETURNING s.*,s.project_id AS "projectId",s.personal_skills AS "personalSkills"`);
        await tx.execute(
          sql`UPDATE workspaces SET session_id=${next},updated_at=now() WHERE id=${id}`,
        );
        await tx.execute(
          sql`INSERT INTO workspace_switches(workspace_id,request_id,previous_id,next_id,created) VALUES (${id},${swap.requestId},${info.sessionId},${next},${!swap.sessionId})`,
        );
        return session.parse(saved);
      }
    }
    const update =
      typeof action === "object"
        ? sql`git=${JSON.stringify(action)}::jsonb`
        : sql`status=${action === "archive" ? "archived" : "active"}`;
    const [saved] = await tx.execute(
      sql`UPDATE workspaces SET ${update},updated_at=now() WHERE id=${id} RETURNING *`,
    );
    return describeWorkspace(saved);
  });
}

export async function inactive(tx: Transaction, id: string) {
  return !!(
    await tx.execute(
      sql`SELECT 1 FROM sessions s JOIN workspaces w ON w.id=s.workspace_id WHERE s.id=${id} AND w.session_id IS DISTINCT FROM s.id`,
    )
  )[0];
}
