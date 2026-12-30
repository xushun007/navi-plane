import { randomUUID } from "node:crypto";
import { type SandboxInfo, type SandboxRequest, terminalOpen } from "@navi/protocol/internal";
import type { Identity as Principal } from "@navi/protocol/public";
import { target } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { type Binding, binding, observe, resource } from "../../domain/sandbox.ts";
import { db } from "./database.ts";
import { type Lease, owned, visible, writable } from "./guards.ts";

const clock = sql`floor(extract(epoch FROM clock_timestamp())*1000)::float8`;
const idle = sql`NOT EXISTS(SELECT FROM runs WHERE "sessionId"=s.id AND status='RUNNING')`;
const free = sql`(s.sandbox_until IS NULL OR s.sandbox_until<=clock_timestamp())`;

// The dashboard reads saved observations only. No credentials, operation tokens
// or writer IDs leave this projection. A missing binding may still have a writer.
export function sandboxSnapshot(actor: Principal) {
  return sql`WITH owned_guests AS (
    SELECT s.id AS "sessionId", s.sandbox->>'id' AS id, s.sandbox->>'state' AS state,
      s.sandbox->'lastUsedAt' AS "lastUsedAt", s.sandbox->'observedAt' AS "observedAt",
      s.sandbox->'retentionSeconds' AS "retentionSeconds",
      floor(extract(epoch FROM s.sandbox_due)*1000)::float8 AS "dueAt",
      NOT (${idle} AND ${free}) AS busy,
      s.sandbox_writer IS NOT NULL AS writer,
      s.sandbox#>>'{pending,action}' AS pending,
      s.sandbox->>'sandboxScope' IS NOT NULL AS scoped
    FROM sessions s WHERE ${visible(actor)} AND s.target->'cloud' IS NOT NULL
      AND (s.sandbox IS NOT NULL OR s.sandbox_writer IS NOT NULL)
  ), candidates AS (
    SELECT *, (NOT busy AND (writer OR pending IS NOT NULL OR NOT scoped)) AS uncertain
    FROM owned_guests WHERE state IN ('running','paused') OR writer OR pending IS NOT NULL
  ), top AS (
    SELECT * FROM candidates ORDER BY uncertain DESC,"dueAt","sessionId" LIMIT 20
  )
  SELECT jsonb_build_object(
    'running', count(*) FILTER (WHERE state='running'),
    'paused', count(*) FILTER (WHERE state='paused'),
    'uncertain', count(*) FILTER (WHERE uncertain),
    'total',count(*),
    'items',coalesce((SELECT jsonb_agg(t ORDER BY uncertain DESC,"dueAt","sessionId") FROM top t),'[]')
  ) FROM candidates`;
}

function persist(current: Binding) {
  const ttl =
    current.state === "running"
      ? Math.min(current.retentionSeconds, current.idleSeconds)
      : current.retentionSeconds;
  const due =
    current.state === "released" ? null : new Date(current.lastUsedAt + ttl * 1000).toISOString();
  return sql`sandbox=${JSON.stringify(current)}::jsonb,sandbox_due=${due}::timestamptz,sandbox_op=NULL,sandbox_until=NULL`;
}

export async function recordSandbox(lease: Lease, info: SandboxInfo) {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute(sql`SELECT s.id,s.sandbox FROM sessions s
      JOIN (SELECT "sessionId" FROM runs WHERE ${owned(lease)} AND dispatched) r
      ON s.id=r."sessionId" WHERE s.target->'cloud' IS NOT NULL AND ${free}
      AND (s.target->'cloud'->>'storage' IS DISTINCT FROM 'agenticfs' OR s.sandbox_writer=${lease.id})
      FOR UPDATE OF s`);
    if (!row) return false;
    const [owner] = await tx.execute(sql`SELECT ${clock} AS ms FROM runs WHERE ${writable(lease)}`);
    if (!owner) return false;
    const prior = binding.nullable().parse(row.sandbox);
    if (!info.sandboxScope) return false;
    if (
      prior &&
      prior.state !== "released" &&
      (prior.id !== info.id || prior.sandboxScope !== info.sandboxScope)
    )
      return false;
    const current = observe(prior, info, Number(owner.ms), true);
    const [changed] = await tx.execute(sql`WITH observed AS (
        UPDATE runs SET observed_sandbox_id=${current.id} WHERE ${owned(lease)} RETURNING id
      ) UPDATE sessions SET ${persist(current)},sandbox_writer=${lease.id}
      WHERE id=${row.id} AND EXISTS (SELECT FROM observed) RETURNING id`);
    return !!changed;
  });
}

export async function readSandbox(actor: Principal, sessionId: string) {
  const [row] =
    await db.execute(sql`SELECT s.sandbox,s.target,s.sandbox_writer,(SELECT storage_key FROM workspaces WHERE session_id=s.id) AS workspace_key,(SELECT storage_scope FROM workspaces WHERE session_id=s.id) AS storage_scope,${clock} AS ms,
    NOT (${idle} AND ${free}) AS busy FROM sessions s WHERE s.id=${sessionId} AND ${visible(actor)}`);
  if (!row) return;
  const selected = target.parse(row.target);
  if (!selected?.cloud) return;
  return {
    workspaceKey: String(row.workspace_key ?? sessionId),
    saved: binding.nullable().parse(row.sandbox),
    storageScope: typeof row.storage_scope === "string" ? row.storage_scope : undefined,
    target: selected,
    now: Number(row.ms),
    busy: !!row.busy,
    writer: typeof row.sandbox_writer === "string" ? row.sandbox_writer : null,
  };
}

// Skip contention before LIMIT. These locks end with the query, so automated
// claims must also skip rows locked since selection. Manual actions still wait.
export async function dueSandboxes() {
  return db.execute<{ id: string }>(sql`SELECT id FROM sessions s WHERE s.sandbox_due<=now()
    AND ${free} AND ${idle} ORDER BY s.sandbox_due,s.id LIMIT 16 FOR UPDATE OF s SKIP LOCKED`);
}

import { archived } from "./workspace-catalog.ts";

type Action = Pick<SandboxRequest, "id" | "action">;
async function claimSandbox(
  sessionId: string,
  manual?: { actor: Principal; command: Action | { action: "terminal"; id?: string } },
) {
  return db.transaction(async (tx) => {
    const [row] =
      await tx.execute(sql`SELECT s.sandbox,s.target,s.sandbox_writer,(SELECT storage_key FROM workspaces WHERE session_id=s.id) AS workspace_key,s.workspace_version,s.work_checkpoint FROM sessions s
    WHERE s.id=${sessionId} ${manual ? sql`AND ${visible(manual.actor)}` : sql`AND s.sandbox_due<=now()`} FOR UPDATE ${manual ? sql`` : sql`SKIP LOCKED`}`);
    if (!row) return 404;
    const selected = target.parse(row.target);
    if (!selected?.cloud) return 404;
    if (
      (manual?.command.action === "terminal" || manual?.command.action === "resume") &&
      (await archived(tx, sessionId))
    )
      return 409;
    const saved = binding.nullable().parse(row.sandbox);
    if (
      !saved ||
      saved.state === "released" ||
      (manual?.command.id !== undefined && manual.command.id !== saved.id)
    )
      return 409;
    if (!saved.sandboxScope && manual) return 503;
    if (saved.pending && manual && manual.command.action !== "destroy") return 409;
    if (
      (manual?.command.action === "terminal" || manual?.command.action === "pause") &&
      saved.state !== "running"
    )
      return 409;
    if (manual?.command.action === "resume" && saved.state !== "paused") return 409;
    if (
      row.sandbox_writer &&
      (manual?.command.action === "terminal" || manual?.command.action === "resume")
    )
      return 409;
    const token = randomUUID();
    const [claimed] = await tx.execute(sql`UPDATE sessions s SET sandbox_op=${token},
    sandbox_until=clock_timestamp()+interval '90 seconds'
    WHERE s.id=${sessionId} AND ${idle} AND ${free} RETURNING ${clock} AS ms`);
    if (!claimed) return 409;
    return { token, saved, selected, row, now: Number(claimed.ms) };
  });
}

export async function reserveSandbox(
  sessionId: string,
  manual?: { actor: Principal; command: Action },
) {
  const claim = await claimSandbox(sessionId, manual);
  if (typeof claim === "number") return claim;
  const { token, saved, selected, now } = claim;
  const expired = now >= saved.lastUsedAt + saved.retentionSeconds * 1000;
  const action =
    manual?.command.action ??
    (!saved.sandboxScope || saved.pending ? "inspect" : expired ? "destroy" : "pause");
  const request: SandboxRequest = {
    sessionId: String(claim.row.workspace_key ?? sessionId),
    target: selected,
    id: saved.id,
    action,
    sandboxScope: saved.sandboxScope,
  };
  return { token, saved, request };
}

// The browser supplies only the session ID. Read all guest and volume pointers
// under the same row lock as admission, including any pending manual edits.
export async function reserveTerminal(actor: Principal, sessionId: string, expected?: string) {
  const claim = await claimSandbox(sessionId, {
    actor,
    command: { action: "terminal", id: expected },
  });
  if (typeof claim === "number") return claim;
  const { token, saved, selected, row } = claim;
  const request = terminalOpen.parse({
    type: "open",
    sandboxScope: saved.sandboxScope,
    sessionId,
    target: selected,
    id: saved.id,
    workspaceVersion: row.workspace_version,
    workCheckpoint: row.work_checkpoint,
  });
  return { token, saved, request, workspaceKey: String(row.workspace_key ?? sessionId) };
}

export type TerminalClaim = Exclude<Awaited<ReturnType<typeof reserveTerminal>>, number>;

export async function updateTerminal(
  { token, request, saved }: TerminalClaim,
  action:
    | { type: "checkpoint"; checkpoint: string }
    | { type: "start" | "service" | "renew" | "closed" },
) {
  const ttl = Math.min(saved.idleSeconds, saved.retentionSeconds);
  const starting = action.type === "start" || action.type === "service";
  const bindingUpdate = starting
    ? sql`jsonb_set(sandbox,'{pending}',${JSON.stringify({ action: action.type === "service" ? "service" : "terminal", token })}::jsonb)`
    : action.type === "closed"
      ? sql`sandbox-'pending'`
      : sql`sandbox`;
  const reservation =
    action.type === "closed"
      ? sql`sandbox_op=NULL,sandbox_until=NULL,sandbox_writer=NULL`
      : sql`sandbox_writer=${token},sandbox_until=clock_timestamp()+interval '90 seconds'`;
  const checkpoint =
    action.type === "checkpoint" ? sql`work_checkpoint=${action.checkpoint},updated=now(),` : sql``;
  // Take the row lock first. An UPDATE blocked on an unchanged row might
  // otherwise evaluate its clock predicate before waiting for the lock.
  return db.transaction(async (tx) => {
    const [locked] = await tx.execute(
      sql`SELECT id FROM sessions WHERE id=${request.sessionId} AND sandbox_op=${token} FOR UPDATE`,
    );
    if (!locked) return false;
    const [row] = await tx.execute(sql`UPDATE sessions s SET ${checkpoint}${reservation},
      sandbox=jsonb_set(${bindingUpdate},'{lastUsedAt}',to_jsonb(${clock})),
      sandbox_due=clock_timestamp()+${ttl}::int*interval '1 second'
    WHERE s.id=${request.sessionId} AND s.sandbox_op=${token} AND s.sandbox_until>clock_timestamp()
      AND ${starting ? sql`s.sandbox_writer IS NULL AND s.sandbox->'pending' IS NULL` : sql`s.sandbox_writer=${token}`}
      AND s.sandbox->>'id'=${request.id} AND s.sandbox->>'sandboxScope'=${request.sandboxScope} AND ${idle} RETURNING s.id`);
    return !!row;
  });
}

// Save intent before sending. Expiring the reservation only permits reconciliation.
export async function dispatchSandbox(
  sessionId: string,
  saved: Binding,
  pending: NonNullable<Binding["pending"]>,
) {
  return db.transaction(async (tx) => {
    const [locked] = await tx.execute(
      sql`SELECT id FROM sessions WHERE id=${sessionId} FOR UPDATE`,
    );
    if (!locked) return;
    const next = { ...saved, pending };
    const [row] = await tx.execute(sql`UPDATE sessions s SET sandbox=${JSON.stringify(next)}::jsonb,
      sandbox_due=sandbox_until WHERE id=${sessionId} AND sandbox_op=${pending.token}
      AND sandbox_until>clock_timestamp() AND sandbox=${JSON.stringify(saved)}::jsonb AND ${idle} RETURNING id`);
    if (row) return next;
  });
}

export function matchesPending(saved: Binding, info: SandboxInfo) {
  const expected = {
    pause: "paused",
    resume: "running",
    destroy: "released",
    terminal: "released",
    service: "released",
  };
  return (
    !saved.pending || info.state === "released" || info.state === expected[saved.pending.action]
  );
}

// Lock before checking the deadline. Delayed polls must match both binding and writer.
export async function confirmSandbox(
  sessionId: string,
  saved: Binding,
  info: SandboxInfo,
  used: boolean,
  token?: string,
  expectedWriter: string | null = null,
) {
  if (
    !info.sandboxScope ||
    (saved.sandboxScope ? saved.sandboxScope !== info.sandboxScope : info.state === "released")
  )
    return;
  if (saved.id !== info.id || !matchesPending(saved, info)) return;
  return db.transaction(async (tx) => {
    const [locked] = await tx.execute(
      sql`SELECT sandbox_writer FROM sessions WHERE id=${sessionId} FOR UPDATE`,
    );
    if (!locked || (!token && locked.sandbox_writer !== expectedWriter)) return;
    const [time] = await tx.execute(sql`SELECT ${clock} AS ms`);
    const now = Number(time.ms);
    // A cleanup node can have different defaults. Only actual use refreshes policy.
    const refreshed = used || saved.pending?.action === "resume";
    const current = observe(
      saved,
      refreshed
        ? info
        : {
            ...info,
            idleSeconds: saved.idleSeconds,
            retentionSeconds: saved.retentionSeconds,
          },
      now,
      refreshed,
    );
    const released = info.state === "released";
    const [row] = await tx.execute(sql`UPDATE sessions s SET ${persist(current)}
      ${released ? sql`,sandbox_writer=NULL` : sql``}
      WHERE s.id=${sessionId} AND s.sandbox=${JSON.stringify(saved)}::jsonb
      AND ${token ? sql`s.sandbox_op=${token} AND s.sandbox_until>clock_timestamp()` : free}
      AND ${idle} RETURNING id`);
    if (row) return resource(current, now, false, false, !released && !!locked.sandbox_writer);
  });
}
export async function abandonSandbox(sessionId: string, token: string) {
  await db.execute(sql`UPDATE sessions SET sandbox_until=NULL,sandbox_op=NULL,
    sandbox=CASE WHEN sandbox_writer=${token} THEN sandbox-'pending' ELSE sandbox END,
    sandbox_writer=CASE WHEN sandbox_writer=${token} THEN NULL ELSE sandbox_writer END,
    sandbox_due=greatest(sandbox_due,clock_timestamp()+interval '30 seconds')
    WHERE id=${sessionId} AND sandbox_op=${token}`);
}

// Drop only the short management reservation. Preserve both intent and any prior writer.
export async function deferInspection(sessionId: string, token: string) {
  await db.execute(sql`UPDATE sessions SET sandbox_until=NULL,sandbox_op=NULL,
    sandbox_due=clock_timestamp()+interval '30 seconds'
    WHERE id=${sessionId} AND sandbox_op=${token} AND sandbox->'pending' IS NOT NULL`);
}
