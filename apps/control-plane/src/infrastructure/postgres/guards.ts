import type { Identity as Principal } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
export type Lease = { id: string; fence: string; queueAgeMs?: number };
// Public reads and mutations are scoped through the immutable parent session.
export const visible = (actor: Principal) =>
  sql`s.tenant_id=${actor.tenantId} AND s.owner_id=${actor.ownerId}`;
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
