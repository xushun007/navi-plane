import { type SandboxRequest, sandboxInfo } from "@navi/protocol/internal";
import type { Principal } from "../../http/identity.ts";
import {
  abandonSandbox,
  confirmSandbox,
  dispatchSandbox,
  dueSandboxes,
  quarantineSandbox,
  readSandbox,
  reserveSandbox,
  resource,
} from "../../infrastructure/postgres/sandbox.ts";
import { candidatesFor, headers } from "../scheduling/registry.ts";

async function invoke(request: SandboxRequest, endpoint: string) {
  const response = await fetch(`${endpoint}/sandbox`, {
    body: JSON.stringify(request),
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Unconfirmed sandbox response");
  }
  const info = sandboxInfo.parse(await response.json());
  if (info.id !== request.id) throw new Error("Unexpected sandbox identity");
  return info;
}

export async function inspectSandbox(actor: Principal, sessionId: string) {
  const row = await readSandbox(actor, sessionId);
  if (!row) return 404;
  const { saved, target, busy, now } = row;
  if (!saved || saved.state === "released" || busy)
    return resource(saved, now, busy, row.uncertain);
  const [node] = await candidatesFor(target);
  if (!node) return resource(saved, now, busy, true);
  const info = await invoke(
    { sessionId, target, id: saved.id, action: "inspect" },
    node.endpoint,
  ).catch(() => undefined);
  if (!info) return resource(saved, now, busy, true);
  const updated = await confirmSandbox(sessionId, saved, info, false);
  if (updated) return updated;
  const fresh = await readSandbox(actor, sessionId);
  return fresh ? resource(fresh.saved, fresh.now, fresh.busy) : 404;
}

export async function manageSandbox(
  sessionId: string,
  manual?: Parameters<typeof reserveSandbox>[1],
) {
  const claim = await reserveSandbox(sessionId, manual);
  if (typeof claim === "number") return claim;
  const { saved, token, request } = claim;
  try {
    const [node] = await candidatesFor(request.target);
    if (!node) {
      if (saved.pending) await quarantineSandbox(sessionId, token);
      else await abandonSandbox(sessionId, token);
      return 503;
    }
    const action = request.action === "inspect" ? saved.pending : request.action;
    if (!action) return 409;
    if (request.action !== "inspect" && !(await dispatchSandbox(sessionId, token, request.action)))
      return 409;
    const info = await invoke(request, node.endpoint);
    // A paused guest may retain its PTY. Only release of that guest proves
    // a lost terminal can no longer modify its workspace.
    const expected = action === "pause" ? "paused" : action === "resume" ? "running" : "released";
    if (info.state !== expected && info.state !== "released") {
      await quarantineSandbox(sessionId, token);
      return 503;
    }
    const updated = await confirmSandbox(
      sessionId,
      { ...saved, pending: action },
      info,
      action === "resume",
      token,
    );
    if (!updated || (info.state === "released" && expected !== "released")) return 409;
    return updated;
  } catch {
    // Only a read-only inspection may automatically resolve an unknown dispatch.
    await quarantineSandbox(sessionId, token);
    return 503;
  }
}

export async function sweepSandboxes() {
  const due = await dueSandboxes();
  const results = await Promise.all(due.map(({ id }) => manageSandbox(id)));
  return results.filter((result) => result === 503).length;
}
