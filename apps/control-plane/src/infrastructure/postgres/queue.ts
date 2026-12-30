import type { Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { type Lease, leaseDeadline, visible } from "./guards.ts";
import { limits as concurrency } from "./limits.ts";

// Count authorized Runs until terminal even if the lease expired. Only live
// preflights reserve capacity. A cooldown has a future lease but no probe.
export const probing = sql`r.status='RUNNING' AND r.probing AND r.lease_until>statement_timestamp() AND NOT r.dispatched`;
const occupied = sql`(r.dispatched OR (${probing}))`;

// Serialize only the choice of owner and acquisition of a fenced lease.
// Separate statements ensure a waiting replica sees the previous commit.
// SKIP LOCKED avoids waiting on a session or a Run while holding this lock.
export async function claim(id?: string): Promise<Lease | undefined> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(4311008)`);
    const claimStartedAt = performance.now();
    const [row] = await tx.execute(sql`WITH usage AS (
 SELECT s.tenant_id,s.owner_id,count(*) AS slots
 FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE r.status='RUNNING' AND ${occupied}
 GROUP BY s.tenant_id,s.owner_id
 ), candidate AS (
 SELECT r.id,s.tenant_id,s.owner_id FROM runs r JOIN sessions s ON s.id=r."sessionId"
 LEFT JOIN scheduler_owners o USING(tenant_id,owner_id)
 LEFT JOIN usage u USING(tenant_id,owner_id)
 WHERE r.status='RUNNING' AND NOT r.dispatched
 AND (r.lease_until IS NULL OR r.lease_until<=statement_timestamp())
 ${id ? sql`AND r.id=${id}` : sql``}
 ${concurrency.global ? sql`AND (SELECT coalesce(sum(slots),0) FROM usage)<${concurrency.global}` : sql``}
 ${concurrency.owner ? sql`AND coalesce(u.slots,0)<${concurrency.owner}` : sql``}
 ORDER BY o.last_turn NULLS FIRST,r.started,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
 ), claimed AS (
 UPDATE runs r SET fence=fence+1,probing=true,lease_until=${leaseDeadline}
 FROM candidate c WHERE r.id=c.id RETURNING r.id,r.fence::text,c.tenant_id,c.owner_id,
 greatest(0,round(extract(epoch from clock_timestamp())*1000-r.started)) AS age
 ), turn AS (
 INSERT INTO scheduler_owners(tenant_id,owner_id,last_turn) SELECT tenant_id,owner_id,nextval('scheduler_turn') FROM claimed
 ON CONFLICT(tenant_id,owner_id) DO UPDATE SET last_turn=excluded.last_turn
 ) SELECT id,fence,age FROM claimed`);
    if (row)
      return {
        id: String(row.id),
        fence: String(row.fence),
        queueAgeMs: Number(row.age),
        claimStartedAt,
      };
  });
}

export function resources(actor: Identity) {
  return sql`SELECT ${concurrency.owner}::int AS "ownerLimit",
 count(*) FILTER(WHERE ${visible(actor)} AND r.dispatched)::int AS active,
 count(*) FILTER(WHERE ${visible(actor)} AND ${probing})::int AS preparing,
 count(*) FILTER(WHERE ${visible(actor)} AND NOT ${occupied})::int AS queued,
 ${concurrency.global ? sql`count(*) FILTER(WHERE ${occupied})>=${concurrency.global}` : sql`false`} AS "globalFull"
 FROM runs r JOIN sessions s ON s.id=r."sessionId" WHERE r.status='RUNNING'`;
}
