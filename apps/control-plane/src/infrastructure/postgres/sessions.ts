import { type Identity, run, session, type Target } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible } from "./guards.ts";

export const listSessions = async (actor: Identity) =>
  session
    .array()
    .parse(
      await db.execute(
        sql`SELECT id,title,target FROM sessions s WHERE ${visible(actor)} ORDER BY updated DESC`,
      ),
    );
export const createSession = async (actor: Identity, target: Target) =>
  session.parse(
    (
      await db.execute(
        sql`INSERT INTO sessions(tenant_id,owner_id,title,target) VALUES (${actor.tenantId},${actor.ownerId},'新会话',${target ? JSON.stringify(target) : null}::jsonb) RETURNING *`,
      )
    )[0],
  );
export async function history(actor: Identity, id: string) {
  const rows =
    await db.execute(sql`SELECT r.* FROM sessions s LEFT JOIN runs r ON s.id=r."sessionId"
    WHERE s.id=${id} AND ${visible(actor)} ORDER BY r.started`);
  if (!rows.length) return null;
  return rows[0].id === null ? [] : run.array().parse(rows);
}
