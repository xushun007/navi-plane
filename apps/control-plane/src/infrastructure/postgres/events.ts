import { runEvent } from "@navi/protocol/events";
import { type Identity as Principal, run } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { client, db } from "./database.ts";
import { visible, visibleRun } from "./guards.ts";

const cursor = run.pick({ sequence: true, status: true });
export async function eventCursor(actor: Principal, id: string) {
  const [row] = await db.execute(
    sql`SELECT sequence,status FROM runs WHERE id=${id} AND ${visibleRun(actor)}`,
  );
  return row ? cursor.parse(row) : undefined;
}

export const listenSteering = (notify: (id: string) => void) =>
  client.listen("navi_steering", notify);
export const listenRuns = (notify: (id: string) => void) =>
  client.listen("navi_run_events", notify);
export const eventPageSize = 64;
export const eventPage = async (actor: Principal, id: string, after: number) => {
  const rows = await db.execute<{
    payload: Record<string, unknown>;
    runId: string;
    sequence: number;
  }>(sql`SELECT e.run_id AS "runId",e.sequence,e.payload FROM run_events e
 JOIN runs r ON r.id=e.run_id JOIN sessions s ON s.id=r."sessionId"
 WHERE e.run_id=${id} AND ${visible(actor)}
 AND e.sequence>${after} ORDER BY e.sequence LIMIT ${eventPageSize}`);
  return rows.map((row) =>
    runEvent.parse({ ...row.payload, runId: row.runId, sequence: row.sequence }),
  );
};
