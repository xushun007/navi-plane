import type { Identity as Principal } from "@navi/protocol/public";
import {
  type ExecutionScope,
  type ExecutionSummary,
  executionPage,
  run,
  session,
  submissionReceipt,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible, visibleRun } from "./guards.ts";
import { probing, resources } from "./queue.ts";

export const listSessions = async (actor: Principal) =>
  session.array().parse(
    await db.execute(
      sql`SELECT id,title,target,project_id AS "projectId",personal_skills AS "personalSkills",
          (SELECT jsonb_build_object('id',r.id,'status',r.status) FROM runs r
           WHERE r."sessionId"=s.id ORDER BY r.started DESC,r.id DESC LIMIT 1) AS latest
        FROM sessions s WHERE ${visible(actor)} ORDER BY updated DESC`,
    ),
  );

export async function history(actor: Principal, id: string) {
  const rows =
    await db.execute(sql`SELECT r.* FROM sessions s LEFT JOIN runs r ON s.id=r."sessionId"
    WHERE s.id=${id} AND ${visible(actor)} ORDER BY r.started,r.id`);
  if (!rows.length) return null;
  return rows[0].id === null ? [] : run.array().parse(rows);
}
export const getRun = async (actor: Principal, id: string) => {
  const [row] = await db.execute(sql`SELECT * FROM runs WHERE id=${id} AND ${visibleRun(actor)}`);
  return row ? run.parse(row) : undefined;
};

export async function receipt(actor: Principal, key: string, sessionId?: string) {
  const scope = sessionId ? sql`s.id=${sessionId}` : sql`s.creation_key=${key}`;
  const [row] =
    await db.execute(sql`SELECT r.id,r."sessionId",s.target FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(actor)} AND ${scope} AND r.request_key=${key}`);
  return row
    ? { data: submissionReceipt.parse(row), target: session.shape.target.parse(row.target) }
    : null;
}

// Keep the cross-session feed small. Details use the normal owner-checked Run route.
export async function listExecutions(
  actor: Principal,
  scope: ExecutionScope,
  before?: Pick<ExecutionSummary, "started" | "id">,
) {
  const limit = 30;
  const status =
    scope === "all"
      ? sql``
      : scope === "active"
        ? sql`AND r.status='RUNNING'`
        : sql`AND r.status<>'RUNNING'`;
  const cursor = before
    ? sql`AND (r.started,r.id)<(${before.started}::double precision,${before.id}::uuid)`
    : sql``;
  const live = scope !== "history";
  const rows =
    await db.execute(sql`SELECT r.id,r."sessionId",s.title,left(r.text,160) AS text,r.status,r.started,r.finished,
   r.dispatched,r.sequence,jsonb_array_length(r.steps) AS steps,
   (${probing}) AS preparing ${live ? sql`,to_jsonb(q) AS resources` : sql``}
   FROM sessions s JOIN runs r ON r."sessionId"=s.id
   ${live ? sql`CROSS JOIN (${resources(actor)}) q` : sql``}
   WHERE ${visible(actor)} ${status} ${cursor}
   ORDER BY r.started DESC,r.id DESC LIMIT ${limit + 1}`);
  return executionPage.parse({
    items: rows.slice(0, limit),
    more: rows.length > limit,
    resources: rows[0]?.resources,
  });
}
