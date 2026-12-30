import type { Identity as Principal } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { leaseDurationMs } from "../../domain/scheduling.ts";
export const leaseDeadline = sql`clock_timestamp()+${leaseDurationMs}::int * interval '1 millisecond'`;
export type Lease = { id: string; fence: string; queueAgeMs?: number; claimStartedAt?: number };
// Keep both checks in the statement that reads or locks the resource.
export function ownedBy(actor: Principal, alias?: "s" | "t" | "w") {
  const prefix = alias ? sql`${sql.identifier(alias)}.` : sql``;
  return sql`${prefix}tenant_id=${actor.tenantId} AND ${prefix}owner_id=${actor.ownerId}`;
}

// Public Run access follows its immutable parent session.
export const visible = (actor: Principal) => ownedBy(actor, "s");
export const visibleRun = (actor: Principal) =>
  sql`EXISTS (SELECT 1 FROM sessions s WHERE s.id=runs."sessionId" AND ${visible(actor)})`;

// Read-only eligibility checks must not lock Run ahead of Session.
export const owned = (lease: Lease) =>
  sql`id=${lease.id} AND status='RUNNING' AND fence=${lease.fence} AND lease_until>clock_timestamp()`;

// A plain UPDATE can test the clock before waiting for a tuple lock. Materialize
// the locked row so the planner cannot push the deadline check below LockRows.
export const writable = (lease: Lease) => sql`id=(
  WITH locked AS MATERIALIZED (
    SELECT id,status,fence,lease_until FROM runs WHERE id=${lease.id} FOR UPDATE
  ) SELECT id FROM locked WHERE ${owned(lease)}
)`;
