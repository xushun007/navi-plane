import { type SandboxRequest, sandboxInfo } from "@navi/protocol/internal";
import type { Identity as Principal } from "@navi/protocol/public";
import { resource } from "../../domain/sandbox.ts";
import {
  abandonSandbox,
  confirmSandbox,
  deferInspection,
  dispatchSandbox,
  dueSandboxes,
  matchesPending,
  readSandbox,
  reserveSandbox,
} from "../../storage.ts";
import { candidatesFor, headers, probe } from "../scheduling/registry.ts";

async function manager(request: SandboxRequest) {
  const { sandboxScope, target, action } = request;
  if (!sandboxScope)
    return action === "inspect"
      ? (await candidatesFor(target)).find((node) => node.sandboxScope)
      : undefined;
  if (action === "resume") return (await candidatesFor(target, sandboxScope))[0];
  return (await probe()).find((node) => node?.sandboxScope === sandboxScope);
}

async function invoke(request: SandboxRequest, endpoint: string, expectedScope?: string) {
  const response = await fetch(`${endpoint}/sandbox`, {
    body: JSON.stringify(request),
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Sandbox request failed");
  }
  const info = sandboxInfo.parse(await response.json());
  if (
    info.id !== request.id ||
    !expectedScope ||
    info.sandboxScope !== expectedScope ||
    (!request.sandboxScope && info.state === "released")
  )
    throw new Error("Unexpected sandbox identity");
  return info;
}

export async function inspectSandbox(actor: Principal, sessionId: string) {
  const row = await readSandbox(actor, sessionId);
  if (!row) return 404;
  const { saved, target, busy, now, writer } = row;
  if (!saved || saved.state === "released" || busy)
    return resource(saved, now, busy, false, !busy && !!writer);
  const request: SandboxRequest = {
    sessionId: row.workspaceKey,
    target,
    id: saved.id,
    action: "inspect",
    sandboxScope: saved.sandboxScope,
  };
  const node = await manager(request);
  const info =
    node && (await invoke(request, node.endpoint, node.sandboxScope).catch(() => undefined));
  if (!info || !matchesPending(saved, info)) return resource(saved, now, busy, true, !!writer);
  const updated = await confirmSandbox(sessionId, saved, info, false, undefined, writer);
  if (updated) return updated;
  const fresh = await readSandbox(actor, sessionId);
  return fresh
    ? resource(fresh.saved, fresh.now, fresh.busy, false, !fresh.busy && !!fresh.writer)
    : 404;
}

export async function manageSandbox(
  sessionId: string,
  manual?: Parameters<typeof reserveSandbox>[1],
) {
  const claim = await reserveSandbox(sessionId, manual);
  if (typeof claim === "number") return claim;
  const { saved, token, request } = claim;
  const node = await manager(request);
  if (!node) {
    await abandonSandbox(sessionId, token);
    return 503;
  }
  const dispatched =
    request.action === "inspect"
      ? saved
      : await dispatchSandbox(sessionId, saved, { action: request.action, token });
  if (!dispatched) return 409;
  const info = await invoke(request, node.endpoint, node.sandboxScope).catch(() => undefined);
  if (!info || !matchesPending(dispatched, info)) {
    await deferInspection(sessionId, token);
    return 503;
  }
  const updated = await confirmSandbox(sessionId, dispatched, info, false, token);
  if (!updated) return 409;
  if (info.state === "released" && (request.action === "pause" || request.action === "resume"))
    return 409;
  return updated;
}

export async function sweepSandboxes() {
  const due = await dueSandboxes();
  const results = await Promise.all(due.map(({ id }) => manageSandbox(id)));
  return results.filter((result) => result === 503).length;
}
