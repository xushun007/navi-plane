import type { Identity as Principal } from "@navi/protocol/public";
import { type Run, run } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { type Lease, visibleRun, writable } from "./guards.ts";

const now = sql`extract(epoch from clock_timestamp())*1000`;

export async function cancelRun(actor: Principal, id: string) {
  return db.execute(
    sql`UPDATE runs SET status='CANCELLED',finished=${now},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='RUNNING' RETURNING id AS "runId","sessionId","runtimeId",trace->>'id' AS "traceId"`,
  );
}

export async function finish(
  lease: Lease,
  status: "FAILED" | "INTERRUPTED",
  failure: string | null = null,
) {
  await db.execute(
    sql`UPDATE runs SET status=${status},failure=${failure},finished=${now},sequence=sequence+1 WHERE ${writable(lease)}`,
  );
}

export async function saveFeedback(actor: Principal, id: string, value: Run["feedback"]) {
  const [row] = await db.execute(
    sql`UPDATE runs SET feedback=${value},sequence=sequence+1 WHERE id=${id} AND ${visibleRun(actor)} AND status='SUCCEEDED' RETURNING *`,
  );
  return row ? run.parse(row) : null;
}
