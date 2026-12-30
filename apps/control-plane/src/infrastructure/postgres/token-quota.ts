import type { Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { Transaction } from "./database.ts";
import { type Lease, writable } from "./guards.ts";
import { limits } from "./limits.ts";

// Caller holds lockDispatch. Use one database day for both check and write,
// even if the transaction spans midnight. Never admit on a stale lease.
export async function tokenReservation(tx: Transaction, lease: Lease, actor: Identity) {
  const { ownerTokens, tenantTokens, reservation } = limits;
  if (!ownerTokens && !tenantTokens) return sql``;
  const [row] =
    await tx.execute(sql`SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date::text AS day,
    coalesce(sum(charged) FILTER (WHERE owner_id=${actor.ownerId}),0)+${reservation} > ${ownerTokens} AS owner_full,
    coalesce(sum(charged),0)+${reservation} > ${tenantTokens} AS tenant_full
  FROM run_token_charges
  WHERE tenant_id=${actor.tenantId} AND quota_day=(statement_timestamp() AT TIME ZONE 'UTC')::date
    ${tenantTokens ? sql`` : sql`AND owner_id=${actor.ownerId}`}`);
  if (!row) return;
  if ((ownerTokens && row.owner_full) || (tenantTokens && row.tenant_full)) {
    await tx.execute(sql`UPDATE runs SET status='FAILED',probing=false,failure='token_quota',
      finished=extract(epoch from clock_timestamp())*1000,sequence=sequence+1
      WHERE ${writable(lease)} AND NOT dispatched`);
    return;
  }
  return sql`quota_day=${row.day}::date,token_reservation=${reservation},`;
}
