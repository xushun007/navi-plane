import { randomUUID } from "node:crypto";
import { type SandboxInfo, type SandboxRequest, sandboxInfo } from "@navi/protocol/internal";
import { sandboxResource, target } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Principal } from "../../http/identity.ts";
import { db, type Lease, owned, visible } from "./store.ts";

const binding = sandboxInfo.extend({
  lastUsedAt: z.number(),
  observedAt: z.number(),
  activeMs: z.number(),
});
type Binding = z.infer<typeof binding>;
const clock = sql`floor(extract(epoch FROM clock_timestamp())*1000)::float8`;
const idle = sql`NOT EXISTS(SELECT FROM runs WHERE "sessionId"=s.id AND status='RUNNING')`;
const free = sql`(s.sandbox_until IS NULL OR s.sandbox_until<=clock_timestamp())`;

function elapsed(value: Binding, now: number) {
  return value.activeMs + (value.state === "running" ? Math.max(0, now - value.observedAt) : 0);
}
function observe(previous: Binding | null, info: SandboxInfo, now: number, used: boolean) {
  const prior = previous?.id === info.id ? previous : undefined;
  return binding.parse({
    ...prior,
    ...info,
    observedAt: now,
    activeMs: prior ? elapsed(prior, now) : Math.max(0, now - (info.startedAt ?? now)),
    lastUsedAt: used || !prior ? now : prior.lastUsedAt,
  });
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
      ON s.id=r."sessionId" WHERE s.target->'cloud' IS NOT NULL AND ${free} FOR UPDATE OF s`);
    if (!row) return false;
    const [owner] = await tx.execute(
      sql`SELECT ${clock} AS ms FROM runs WHERE ${owned(lease)} FOR UPDATE`,
    );
    if (!owner) return false;
    const current = observe(binding.nullable().parse(row.sandbox), info, Number(owner.ms), true);
    const [changed] = await tx.execute(sql`UPDATE sessions SET ${persist(current)}
      WHERE id=${row.id} AND EXISTS (SELECT FROM runs WHERE ${owned(lease)}) RETURNING id`);
    return !!changed;
  });
}

export function resource(saved: Binding | null, now: number, busy: boolean, unknown = false) {
  if (!saved)
    return sandboxResource.parse({
      state: "empty",
      busy,
      idleSeconds: 1800,
      retentionSeconds: 604800,
      activeMs: 0,
    });
  const { observedAt, ...data } = saved;
  const activeMs = elapsed(saved, unknown ? observedAt : now);
  // Mainland default compute reference rate. Excludes storage, traffic and discounts.
  const estimatedCny =
    data.cpu && data.memoryMB
      ? (activeMs / 3600000) * (0.078 * data.cpu + (0.039 * data.memoryMB) / 1024)
      : undefined;
  return sandboxResource.parse({
    ...data,
    state: unknown ? "unknown" : data.state,
    activeMs,
    busy,
    estimatedCny,
  });
}
export async function readSandbox(actor: Principal, sessionId: string) {
  const [row] = await db.execute(sql`SELECT s.sandbox,s.target,${clock} AS ms,
    NOT (${idle} AND ${free}) AS busy FROM sessions s WHERE s.id=${sessionId} AND ${visible(actor)}`);
  if (!row) return;
  const selected = target.parse(row.target);
  if (!selected?.cloud) return;
  return {
    saved: binding.nullable().parse(row.sandbox),
    target: selected,
    now: Number(row.ms),
    busy: !!row.busy,
  };
}

export async function dueSandboxes() {
  return db.execute<{ id: string }>(sql`SELECT id FROM sessions s WHERE s.sandbox_due<=now()
    AND ${free} AND ${idle} ORDER BY s.sandbox_due LIMIT 16`);
}

type Action = Pick<SandboxRequest, "id" | "action">;
export async function reserveSandbox(
  sessionId: string,
  manual?: { actor: Principal; command: Action },
) {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute(sql`SELECT s.sandbox,s.target FROM sessions s
    WHERE s.id=${sessionId} ${manual ? sql`AND ${visible(manual.actor)}` : sql`AND s.sandbox_due<=now()`} FOR UPDATE`);
    if (!row) return 404;
    const selected = target.parse(row.target);
    if (!selected?.cloud) return 404;
    const saved = binding.nullable().parse(row.sandbox);
    if (!saved || saved.state === "released" || (manual && manual.command.id !== saved.id))
      return 409;
    if (manual?.command.action === "pause" && saved.state !== "running") return 409;
    if (manual?.command.action === "resume" && saved.state !== "paused") return 409;
    const token = randomUUID();
    const [claimed] = await tx.execute(sql`UPDATE sessions s SET sandbox_op=${token},
    sandbox_until=clock_timestamp()+interval '90 seconds'
    WHERE s.id=${sessionId} AND ${idle} AND ${free} RETURNING ${clock} AS ms`);
    if (!claimed) return 409;
    const expired = Number(claimed.ms) >= saved.lastUsedAt + saved.retentionSeconds * 1000;
    const action = manual?.command.action ?? (expired ? "destroy" : "pause");
    const request: SandboxRequest = { sessionId, target: selected, id: saved.id, action };
    return { token, saved, request };
  });
}

// Reads use optimistic CAS only. A delayed poll cannot undo a later action or Run.
export async function confirmSandbox(
  sessionId: string,
  saved: Binding,
  info: SandboxInfo,
  used: boolean,
  token?: string,
) {
  const [time] = await db.execute(sql`SELECT ${clock} AS ms`);
  const now = Number(time.ms);
  const current = observe(saved, info, now, used);
  const [row] = await db.execute(sql`UPDATE sessions s SET ${persist(current)}
   WHERE s.id=${sessionId} AND s.sandbox=${JSON.stringify(saved)}::jsonb
   AND ${token ? sql`s.sandbox_op=${token} AND s.sandbox_until>clock_timestamp()` : free}
   AND ${idle} RETURNING id`);
  if (row) return resource(current, now, false);
}
export async function abandonSandbox(sessionId: string, token: string) {
  await db.execute(sql`UPDATE sessions SET sandbox_until=NULL,sandbox_op=NULL,
    sandbox_due=greatest(sandbox_due,clock_timestamp()+interval '30 seconds')
    WHERE id=${sessionId} AND sandbox_op=${token}`);
}
