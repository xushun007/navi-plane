import type { Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { type NodeInfo, selectRuntime, workspaceFailure } from "../../domain/scheduling.ts";
import { db } from "./database.ts";
import { type Lease, leaseDeadline, writable } from "./guards.ts";
import { limits as concurrency } from "./limits.ts";
import { lockDispatch, runtimeState } from "./runtime-admission.ts";
import { tokenReservation } from "./token-quota.ts";

const now = sql`extract(epoch from clock_timestamp())*1000`;
const queueExpired = sql`started<=${now}-180000`;

// Serialize only the database reservation. Never hold a lock across network I/O.
export async function dispatch(
  lease: Lease,
  nodes: NodeInfo[],
  partial = false,
  enabled?: (actor: Identity) => boolean,
) {
  return db.transaction(async (tx) => {
    // Workspace lifecycle operations also lock Workspace before Session.
    const [workspace] = await tx.execute(sql`SELECT w.id,w.storage_scope FROM workspaces w
      JOIN runs r ON r."sessionId"=w.session_id WHERE r.id=${lease.id}
      AND w.target->'cloud'->>'storage'='agenticfs' AND w.status='active' FOR UPDATE OF w`);
    const [guest] =
      await tx.execute(sql`SELECT s.id,s.target->'cloud'->>'storage' AS storage,s.sandbox->>'state' AS state,s.sandbox->>'sandboxScope' AS scope FROM sessions s
      JOIN runs r ON r."sessionId"=s.id WHERE r.id=${lease.id}
      AND (s.sandbox->>'state' IN ('running','paused') OR s.target->'cloud'->>'storage'='agenticfs')
      FOR UPDATE OF s`);
    await lockDispatch(tx);
    const states = await runtimeState(
      nodes.map((node) => node.runtimeId),
      tx,
    );
    // Check the authoritative binding under the Session lock before granting a writer.
    const eligible = nodes.filter((node) => {
      if (
        (guest?.state === "running" || guest?.state === "paused") &&
        (!node.sandboxScope || node.sandboxScope !== guest.scope)
      )
        return false;
      if (guest?.storage !== "agenticfs") return true;
      if (!workspace || !node.sandboxScope || !node.storageScope) return false;
      // No historical authority for an existing instance: require reconciliation.
      const pinned = workspace.storage_scope ?? guest.scope;
      if (!pinned) return !guest.state;
      // A legacy credential-scoped workspace can adopt an explicit ID only
      // while the original credential is still present.
      return pinned === node.storageScope || pinned === node.sandboxScope;
    });
    const selected = selectRuntime(
      eligible.filter((node) => states.get(node.runtimeId)?.paused === false),
      new Map(Array.from(states, ([id, state]) => [id, state.reserved])),
    );
    // Check after reservation contention. A slot appearing after the deadline
    // must not revive an expired queue entry or interrupt an authorized run.
    const expired =
      await tx.execute(sql`UPDATE runs SET status='FAILED',failure='unavailable',finished=${now},sequence=sequence+1
      WHERE ${writable(lease)} AND NOT dispatched AND ${queueExpired} RETURNING id`);
    if (expired.length) return;
    // Use the immutable Session owner, not a principal captured at submission
    // or claim. Recheck after both dispatch and Run lock contention.
    const [actor] =
      await tx.execute<Identity>(sql`SELECT s.tenant_id AS "tenantId", s.owner_id AS "ownerId"
      FROM sessions s JOIN runs r ON r."sessionId"=s.id
      WHERE r.id=(SELECT id FROM runs WHERE ${writable(lease)} AND NOT dispatched)`);
    if (!actor) return;
    let denial: string | undefined;
    try {
      if (enabled && !enabled(actor)) denial = "authorization_revoked";
    } catch {
      denial = "identity_unavailable";
    }
    if (denial) {
      // Persist the refusal on the original Run, including its fence and finish time.
      await tx.execute(sql`UPDATE runs SET status='FAILED',failure=${denial},probing=false,finished=${now},sequence=sequence+1
        WHERE ${writable(lease)} AND NOT dispatched`);
      return;
    }
    // A lease can straddle a restart or a limit change. Recheck under the
    // runtime reservation lock, including pre-existing dispatches.
    if (selected && (concurrency.owner || concurrency.global)) {
      const [capacity] = await tx.execute(sql`SELECT
        count(*) FILTER (WHERE s.tenant_id=${actor.tenantId} AND s.owner_id=${actor.ownerId})::int AS used,
        count(*)::int AS total
        FROM runs r JOIN sessions s ON s.id=r."sessionId"
        WHERE r.status='RUNNING' AND r.dispatched`);
      if (
        (concurrency.owner && Number(capacity.used) >= concurrency.owner) ||
        (concurrency.global && Number(capacity.total) >= concurrency.global)
      ) {
        if (!partial) await defer();
        return;
      }
    }
    async function defer() {
      await tx.execute(sql`UPDATE runs SET fence=fence+1,probing=false,lease_until=clock_timestamp()+interval '1 second'
 WHERE ${writable(lease)} AND NOT dispatched`);
    }
    if (!selected) {
      // Pending probes may still find capacity. Keep this lease for the final pass.
      if (partial) return;
      const failure = workspaceFailure(eligible);
      if (failure) {
        await tx.execute(sql`UPDATE runs SET status='FAILED',failure=${failure},finished=${now},sequence=sequence+1
          WHERE ${writable(lease)} AND NOT dispatched`);
        return;
      }
      // No authorization was granted. Yield the slot so unrelated runs can progress.
      await defer();
      return;
    }
    const reservation = await tokenReservation(tx, lease, actor);
    if (!reservation) return;
    const rows = await tx.execute(
      sql`UPDATE runs SET ${reservation} dispatched=true,probing=false,"runtimeId"=${selected.runtimeId},sequence=sequence+1 WHERE ${writable(lease)} AND NOT dispatched RETURNING id`,
    );
    if (!rows.length) return;
    if (guest?.storage === "agenticfs" && workspace.storage_scope !== selected.storageScope) {
      await tx.execute(
        sql`UPDATE workspaces SET storage_scope=${selected.storageScope},updated_at=now() WHERE id=${workspace.id}`,
      );
    }
    if (guest && guest.storage !== "agenticfs") {
      const [reserved] = await tx.execute(sql`UPDATE sessions SET sandbox_writer=${lease.id}
        WHERE id=${guest.id} AND sandbox_writer IS NULL RETURNING id`);
      if (!reserved) throw Error("Sandbox writer not released");
    }
    return selected;
  });
}
// Lock Session before Run. Cancellation and expiry before this grant leave
// no writer. After commit, even a lost permit response must preserve it.
export async function authorizeMount(lease: Lease, runtimeId: string, storageScope: string) {
  return db.transaction(async (tx) => {
    // Dispatch and permission delivery are separated by network I/O. Pin the
    // same workspace before locking its session and checking the live fence.
    const [workspace] = await tx.execute(sql`SELECT w.id FROM workspaces w
      JOIN runs r ON r."sessionId"=w.session_id WHERE r.id=${lease.id}
      AND w.status='active' AND w.storage_scope=${storageScope} FOR UPDATE OF w`);
    if (!workspace) return false;
    const [session] =
      await tx.execute(sql`SELECT s.id FROM sessions s JOIN workspaces w ON w.session_id=s.id
 WHERE w.id=${workspace.id} AND w.tenant_id=s.tenant_id AND w.owner_id=s.owner_id
 AND w.target->>'ref'=s.target->>'ref' AND s.target->'cloud'->>'storage'='agenticfs'
 AND s.sandbox_writer IS NULL AND s.sandbox->'pending' IS NULL
 AND (s.sandbox_until IS NULL OR s.sandbox_until<=clock_timestamp()) FOR UPDATE OF s`);
    if (!session) return false;
    const [row] = await tx.execute(sql`UPDATE sessions SET sandbox_writer=${lease.id}
 WHERE id=${session.id} AND EXISTS(SELECT FROM runs WHERE ${writable(lease)} AND dispatched AND "runtimeId"=${runtimeId}) RETURNING id`);
    return !!row;
  });
}
// Only a matching pre-execution receipt can end a dispatched Run without
// quarantining its guest. Lock Session before Run, like successful publication.
export async function rejectDispatch(lease: Lease, runtimeId: string) {
  return db.transaction(async (tx) => {
    const [session] =
      await tx.execute(sql`SELECT s.id FROM sessions s JOIN runs r ON s.id=r."sessionId"
      WHERE r.id=${lease.id} FOR UPDATE OF s`);
    if (!session) return false;
    const [rejected] = await tx.execute(sql`UPDATE runs SET status='FAILED',failure='not_started',
      finished=${now},sequence=sequence+1 WHERE ${writable(lease)} AND dispatched AND "runtimeId"=${runtimeId} RETURNING id`);
    if (!rejected) return false;
    await tx.execute(sql`UPDATE sessions SET sandbox_writer=NULL
      WHERE id=${session.id} AND sandbox_writer=${lease.id}`);
    return true;
  });
}

export async function renew(lease: Lease) {
  const rows = await db.execute(
    sql`UPDATE runs SET lease_until=${leaseDeadline} WHERE ${writable(lease)} RETURNING id`,
  );
  return rows.length === 1;
}

// Once dispatch was authorized we cannot prove that retrying is safe.
export async function reconcile() {
  // Separate batches keep a queue backlog from delaying lost-lease recovery.
  return db.execute(sql`WITH queued AS (
    SELECT id FROM runs WHERE status='RUNNING' AND NOT dispatched AND ${queueExpired}
    ORDER BY started,id LIMIT 100 FOR UPDATE SKIP LOCKED
  ), lost AS (
    SELECT id FROM runs WHERE status='RUNNING' AND dispatched AND lease_until<=clock_timestamp()
    ORDER BY lease_until LIMIT 100 FOR UPDATE SKIP LOCKED
  ), expired AS (
    SELECT id FROM queued UNION ALL SELECT id FROM lost
  ) UPDATE runs r SET status=CASE WHEN r.dispatched THEN 'INTERRUPTED' ELSE 'FAILED' END,
    failure=CASE WHEN r.dispatched THEN r.failure ELSE 'unavailable' END,
    finished=${now},sequence=sequence+1
    FROM expired WHERE r.id=expired.id RETURNING r.dispatched,r.id AS "runId",r."sessionId",r."runtimeId",r.trace->>'id' AS "traceId"`);
}
