import { type Identity, type Run, run } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, now } from "./database.ts";
import { type Lease, visibleRun, writable } from "./guards.ts";

export type RunTransition = {
  runId: string;
  sessionId: string;
  runtimeId: string | null;
  traceId: string | null;
};

export async function cancelRun(actor: Identity, id: string): Promise<RunTransition | undefined> {
  const [cancelled] = await db.execute<RunTransition>(
    sql`UPDATE runs SET status='CANCELLED',finished=${now},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='RUNNING' RETURNING id AS "runId","sessionId","runtimeId",trace->>'id' AS "traceId"`,
  );
  return cancelled;
}

export const getRun = async (actor: Identity, id: string) => {
  const [row] = await db.execute(sql`SELECT * FROM runs WHERE id=${id} AND ${visibleRun(actor)}`);
  return row ? run.parse(row) : undefined;
};

export async function finish(
  lease: Lease,
  status: "FAILED" | "INTERRUPTED",
  failure: string | null = null,
) {
  await db.execute(
    sql`UPDATE runs SET status=${status},failure=${failure},finished=${now},sequence=sequence+1 WHERE ${writable(lease)}`,
  );
}

export async function saveFeedback(actor: Identity, id: string, value: Run["feedback"]) {
  const [row] = await db.execute(
    sql`UPDATE runs SET feedback=${value},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='SUCCEEDED' RETURNING *`,
  );
  return row ? run.parse(row) : null;
}
