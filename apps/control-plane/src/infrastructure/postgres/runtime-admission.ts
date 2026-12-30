import type { Identity, RuntimeAdmission } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";

// Serialize admission decisions with the existing dispatch reservation.
// No network calls while held. Read in the next statement after lock acquisition.
export const lockDispatch = (tx: Transaction) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(4311007)`);

export async function runtimeState(ids: string[], connection: Transaction | typeof db = db) {
  const state = new Map<string, RuntimeAdmission & { reserved: number }>();
  if (!ids.length) return state;
  const rows = await connection.execute<{
    id: string;
    paused: boolean;
    revision: string | null;
    reserved: number;
  }>(sql`
 SELECT n.id,coalesce(a.paused,false) AS paused,a.revision,coalesce(load.reserved,0) AS reserved
 FROM unnest(ARRAY[${sql.join(
   ids.map((id) => sql`${id}::uuid`),
   sql`,`,
 )}]) n(id)
 LEFT JOIN LATERAL (
   SELECT paused,revision FROM runtime_admission WHERE runtime_id=n.id ORDER BY sequence DESC LIMIT 1
 ) a ON true
 LEFT JOIN (
   SELECT "runtimeId",count(*)::int AS reserved FROM runs
   WHERE status='RUNNING' AND dispatched GROUP BY "runtimeId"
 ) load ON load."runtimeId"=n.id`);
  for (const { id, ...item } of rows) state.set(id, item);
  return state;
}

export function setAdmission(actor: Identity, id: string, input: RuntimeAdmission) {
  return db.transaction(async (tx) => {
    await lockDispatch(tx);
    const current = (await runtimeState([id], tx)).get(id);
    if (!current || current.revision !== input.revision || current.paused === input.paused)
      return false;
    await tx.execute(sql`INSERT INTO runtime_admission(runtime_id,paused,tenant_id,owner_id)
 VALUES(${id},${input.paused},${actor.tenantId},${actor.ownerId})`);
    return true;
  });
}
