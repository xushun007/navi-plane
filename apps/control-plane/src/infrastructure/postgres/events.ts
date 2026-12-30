import { runEvent, taskEvent } from "@navi/protocol/events";
import { type Identity as Principal, run } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { client, db } from "./database.ts";
import { ownedBy, visible, visibleRun } from "./guards.ts";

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

export const listenTasks = (notify: (key: string) => void) =>
  client.listen("navi_task_events", (payload) => {
    try {
      notify(JSON.stringify(JSON.parse(payload)));
    } catch {
      // Ignore malformed wakeups. Subscribers also poll on each heartbeat.
    }
  });

export async function taskEventCursor(actor: Principal) {
  const [row] = await db.execute<{ sequence: string }>(
    sql`SELECT sequence FROM task_event_heads WHERE ${ownedBy(actor)}`,
  );
  return Number(row?.sequence ?? 0);
}

export async function taskEventPage(actor: Principal, after: number) {
  const rows =
    await db.execute(sql`SELECT sequence::float8 AS sequence,task_id AS "taskId",revision,stage,
    kind AS type,run_id AS "runId",run_status AS "runStatus",
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
    FROM task_events WHERE ${ownedBy(actor)} AND sequence>${after}
    ORDER BY sequence LIMIT ${eventPageSize}`);
  return rows.map((row) => taskEvent.parse(row));
}
