import type { Identity as Principal } from "@navi/protocol/public";
import { run, session, submissionReceipt } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible, visibleRun } from "./guards.ts";

export const listSessions = async (actor: Principal) =>
  session
    .array()
    .parse(
      await db.execute(
        sql`SELECT id,title,target,personal_skills AS "personalSkills" FROM sessions s WHERE ${visible(actor)} ORDER BY updated DESC`,
      ),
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

export async function receipt(actor: Principal, key: string, sessionId?: string) {
  const scope = sessionId ? sql`s.id=${sessionId}` : sql`s.creation_key=${key}`;
  const [row] =
    await db.execute(sql`SELECT r.id,r."sessionId",s.target FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(actor)} AND ${scope} AND r.request_key=${key}`);
  return row
    ? { data: submissionReceipt.parse(row), target: session.shape.target.parse(row.target) }
    : null;
}
