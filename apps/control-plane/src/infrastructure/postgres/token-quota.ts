import { sql } from "drizzle-orm";
import type { Transaction } from "./database.ts";
import { type Lease, writable } from "./guards.ts";
import { limits } from "./limits.ts";

// Caller holds lockDispatch. Use one database day for both check and write,
// even if the transaction spans midnight. Never admit on a stale lease.
export async function tokenReservation(tx: Transaction, lease: Lease) {
  const { ownerTokens, tenantTokens, reservation } = limits;
  if (!ownerTokens && !tenantTokens) return sql``;
  const [row] = await tx.execute(sql`WITH actor AS (
    SELECT s.tenant_id,s.owner_id,(statement_timestamp() AT TIME ZONE 'UTC')::date AS day
    FROM sessions s JOIN runs r ON r."sessionId"=s.id WHERE r.id=${lease.id}
  )
  SELECT a.day::text AS day,
    coalesce(sum(c.charged) FILTER (WHERE c.owner_id=a.owner_id),0)+${reservation} > ${ownerTokens} AS owner_full,
    coalesce(sum(c.charged),0)+${reservation} > ${tenantTokens} AS tenant_full
  FROM actor a LEFT JOIN run_token_charges c ON c.tenant_id=a.tenant_id AND c.quota_day=a.day
  GROUP BY a.day,a.owner_id`);
  if (!row) return;
  if ((ownerTokens && row.owner_full) || (tenantTokens && row.tenant_full)) {
    await tx.execute(sql`UPDATE runs SET status='FAILED',probing=false,failure='token_quota',
      finished=extract(epoch from clock_timestamp())*1000,sequence=sequence+1
      WHERE ${writable(lease)} AND NOT dispatched`);
    return;
  }
  return sql`quota_day=${row.day}::date,token_reservation=${reservation},`;
}
