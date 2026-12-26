import type { Run, Step } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { type Lease, owned, writable } from "./guards.ts";

// A repeated snapshot is accepted without advancing the SSE cursor. The row lock
// checks the lease even when the plan has not changed.
export async function updatePlan(lease: Lease, plan: Run["plan"]) {
  const rows = await db.execute(sql`WITH writable AS (
    SELECT id, plan, ${JSON.stringify(plan)}::jsonb AS incoming FROM runs
    WHERE ${writable(lease)} AND dispatched FOR UPDATE
  ), changed AS (
    UPDATE runs SET plan=w.incoming,sequence=sequence+1 FROM writable w
    WHERE runs.id=w.id AND w.plan IS DISTINCT FROM w.incoming
  ) SELECT id FROM writable`);
  return rows.length === 1;
}
export async function updateContext(lease: Lease, context: NonNullable<Run["context"]>) {
  const rows = await db.execute(
    sql`UPDATE runs SET context=${JSON.stringify(context)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)} AND dispatched RETURNING id`,
  );
  return rows.length === 1;
}
export async function attachTrace(lease: Lease, trace: NonNullable<Run["trace"]>) {
  const rows = await db.execute(
    sql`UPDATE runs SET trace=${JSON.stringify(trace)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)} AND dispatched AND trace IS NULL RETURNING id`,
  );
  return rows.length === 1;
}
export const markThinking = (lease: Lease, durationMs: number | null) =>
  db.execute(
    sql`UPDATE runs SET thinking=coalesce(thinking,'{}'::jsonb) || ${JSON.stringify({ durationMs })}::jsonb,sequence=sequence+1 WHERE ${writable(lease)}`,
  );
export const append = async (lease: Lease, chunk: string, field: "delta" | "thinking.delta") =>
  field === "thinking.delta"
    ? db.execute(
        sql`UPDATE runs SET thinking=jsonb_set(thinking,'{text}',to_jsonb(coalesce(thinking->>'text','') || ${chunk}::text)),sequence=sequence+1 WHERE ${writable(lease)} AND thinking IS NOT NULL RETURNING id`,
      )
    : db.execute(
        sql`UPDATE runs SET answer=answer || ${chunk}, sequence=sequence+1 WHERE ${writable(lease)} RETURNING id`,
      );

export async function updateSteps(lease: Lease, steps: Step[], checkpoint?: string) {
  const update = sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb,sequence=sequence+1 WHERE ${writable(lease)}`;
  if (!checkpoint) {
    await db.execute(update);
    return;
  }
  await db.transaction(async (tx) => {
    // Match submit and succeed. Recheck ownership after waiting for the session.
    const [session] =
      await tx.execute(sql`SELECT s.id,s.workspace_version,s.work_checkpoint FROM sessions s JOIN
      (SELECT "sessionId" FROM runs WHERE ${owned(lease)}) r ON s.id=r."sessionId"
      FOR UPDATE OF s`);
    if (!session) return;
    const [changed] =
      await tx.execute(sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb, sequence=sequence+1,
        work_base=CASE WHEN work_end IS NULL THEN ${session.workspace_version}::uuid ELSE work_base END,
        work_start=CASE WHEN work_end IS NULL THEN ${session.work_checkpoint}::uuid ELSE work_start END,
        work_end=${checkpoint},"workChanges"=true WHERE ${writable(lease)} RETURNING "sessionId"`);
    if (changed)
      await tx.execute(
        sql`UPDATE sessions SET work_checkpoint=${checkpoint} WHERE id=${changed.sessionId}`,
      );
  });
}
