import { type SandboxRequest, sandboxInfo } from "@navi/protocol/internal";
import type { Identity as Principal } from "@navi/protocol/public";
import { resource } from "../../domain/sandbox.ts";
import {
  abandonSandbox,
  confirmSandbox,
  dueSandboxes,
  readSandbox,
  reserveSandbox,
} from "../../storage.ts";
import { candidatesFor, headers } from "../scheduling/registry.ts";

async function invoke(request: SandboxRequest) {
  const [node] = await candidatesFor(request.target);
  if (!node) return;
  const response = await fetch(`${node.endpoint}/sandbox`, {
    body: JSON.stringify(request),
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  const info = sandboxInfo.parse(await response.json());
  if (info.id !== request.id) throw new Error("Unexpected sandbox identity");
  return info;
}

export async function inspectSandbox(actor: Principal, sessionId: string) {
  const row = await readSandbox(actor, sessionId);
  if (!row) return 404;
  const { saved, target, busy, now, writer } = row;
  if (!saved || saved.state === "released" || busy)
    return resource(saved, now, busy, false, !busy && !!writer);
  const info = await invoke({ sessionId, target, id: saved.id, action: "inspect" }).catch(
    () => undefined,
  );
  if (!info) return resource(saved, now, busy, true, !!writer);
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
  try {
    const info = await invoke(request);
    if (!info) {
      await abandonSandbox(sessionId, token);
      return 503;
    }
    const updated = await confirmSandbox(
      sessionId,
      saved,
      info,
      request.action === "resume",
      token,
    );
    if (!updated) return 409;
    const expected =
      request.action === "destroy"
        ? "released"
        : request.action === "resume"
          ? "running"
          : "paused";
    if (info.state !== expected) return info.state === "released" ? 409 : 503;
    return updated;
  } catch {
    // Unknown transport outcome. Let the reservation expire before a new operation.
    return 503;
  }
}

export async function sweepSandboxes() {
  const due = await dueSandboxes();
  const results = await Promise.all(due.map(({ id }) => manageSandbox(id)));
  return results.filter((result) => result === 503).length;
}
