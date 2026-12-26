import type { Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { type Lease, owned, visible } from "./guards.ts";

const pending = (id: string) => sql`EXISTS (SELECT FROM jsonb_array_elements(steps) item
 WHERE item->>'id'=${id} AND item->>'tool'='mcp' AND item->>'status'='running'
 AND item->'approval'->>'status'='pending')`;

export async function recordDecision(actor: Identity, runId: string, id: string, allow: boolean) {
  const rows = await db.execute(sql`WITH current_run AS MATERIALIZED (
 SELECT r.id,r.lease_until FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE r.id=${runId} AND ${visible(actor)} AND r.status='RUNNING' AND ${pending(id)} FOR UPDATE OF r
)
INSERT INTO tool_decisions(run_id,step_id,allowed)
SELECT id,${id},${allow} FROM current_run WHERE lease_until>clock_timestamp()
ON CONFLICT DO NOTHING RETURNING step_id`);
  return rows.length === 1;
}

export async function readDecision(lease: Lease, id: string) {
  const [row] = await db.execute(sql`SELECT (SELECT allowed FROM tool_decisions
 WHERE run_id=runs.id AND step_id=${id}) AS allowed FROM runs WHERE ${owned(lease)} AND ${pending(id)}`);
  return row?.allowed;
}
