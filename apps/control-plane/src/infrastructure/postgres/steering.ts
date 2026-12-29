import type { Identity as Principal } from "@navi/protocol/public";
import { externalHarness, type SteerInput, steerInput, steeringItem } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { type Lease, owned, visible, writable } from "./guards.ts";

const now = sql`extract(epoch from clock_timestamp())*1000`;

// Serialize submissions with completion and acknowledgement on the same Run row.
// A retry may still read its committed receipt after the Run has ended.
export function enqueueSteering(actor: Principal, runId: string, input: SteerInput) {
  return db.transaction(async (tx) => {
    const [row] =
      await tx.execute(sql`SELECT r.status,s.target IS NOT NULL AND s.target->>'harness' IS DISTINCT FROM ${externalHarness} AS supported,
      (SELECT item FROM jsonb_array_elements(r.steering) item WHERE item->>'id'=${input.id}) AS prior
      FROM runs r JOIN sessions s ON s.id=r."sessionId"
      WHERE r.id=${runId} AND ${visible(actor)} FOR UPDATE OF r`);
    if (!row) return null;
    if (row.prior) {
      const prior = steeringItem.parse(row.prior);
      return prior.text === input.text ? prior : ("KEY_CONFLICT" as const);
    }
    if (!row.supported) return "STEERING_UNSUPPORTED" as const;
    if (row.status !== "RUNNING") return "RUN_CLOSED" as const;
    const [saved] = await tx.execute(sql`UPDATE runs SET steering=steering ||
      jsonb_build_object('id',${input.id}::text,'text',${input.text}::text,'status','queued','created',${now}),
      sequence=sequence+1 WHERE id=${runId} RETURNING steering->-1 AS receipt`);
    return steeringItem.parse(saved.receipt);
  });
}

export async function pendingSteering(lease: Lease): Promise<SteerInput[]> {
  const rows = await db.execute(sql`SELECT item->>'id' AS id, item->>'text' AS text
    FROM runs, jsonb_array_elements(steering) WITH ORDINALITY AS entries(item, ord)
    WHERE ${owned(lease)} AND dispatched AND item->>'status'='queued' ORDER BY ord`);
  return steerInput.array().parse(rows);
}

// An SDK receipt can overtake the HTTP handoff. Never move an applied item
// backwards or advance the public sequence for a replayed acknowledgement.
export async function markSteering(lease: Lease, id: string, status: "accepted" | "applied") {
  const rows = await db.execute(sql`WITH writable AS (
    SELECT id,steering FROM runs WHERE ${writable(lease)} AND dispatched FOR UPDATE
  ), matched AS (
    SELECT id,ord-1 AS idx,item->>'status' AS previous FROM writable,
      jsonb_array_elements(steering) WITH ORDINALITY AS entries(item,ord)
      WHERE item->>'id'=${id}
  ), changed AS (
    UPDATE runs SET steering=jsonb_set(steering,ARRAY[m.idx::text,'status'],to_jsonb(${status}::text)),
      sequence=sequence+1 FROM matched m WHERE runs.id=m.id AND m.previous<>'applied'
      AND m.previous<>${status}
  ) SELECT id FROM matched`);
  return rows.length === 1;
}
