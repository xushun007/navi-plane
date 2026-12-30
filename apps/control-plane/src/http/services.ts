import type { ServiceRequest } from "@navi/protocol/internal";
import { serviceAction, serviceReply } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { candidatesFor, headers } from "../modules/scheduling/registry.ts";
import {
  abandonSandbox,
  deferInspection,
  readSandbox,
  reserveTerminal,
  updateTerminal,
} from "../storage.ts";

async function invoke(endpoint: string, request: ServiceRequest) {
  const res = await fetch(`${endpoint}/services`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(35000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error("Service endpoint failed");
  }
  return serviceReply.parse(await res.json());
}

export function registerServices(app: FastifyInstance) {
  app.post("/v1/sessions/:id/sandbox/services", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const sessionId = z.object({ id: z.uuid() }).parse(req.params).id;
    const command = serviceAction.parse(req.body);
    const row = await readSandbox(req.principal, sessionId);
    if (!row) return reply.code(404).send();
    if (row.saved?.state !== "running" || row.saved.id !== command.id)
      return reply.code(409).send();
    const sandboxScope = row.saved.sandboxScope;
    if (!sandboxScope) return reply.code(503).send();
    const nodes = await candidatesFor(row.target, sandboxScope);
    if (command.action === "list" || command.action === "logs") {
      const request = {
        sessionId: row.workspaceKey,
        sandboxScope,
        id: command.id,
        command,
        target: row.target,
        workspaceVersion: null,
        workCheckpoint: null,
      };
      for (const node of nodes) {
        const result = await invoke(node.endpoint, request).catch(() => undefined);
        if (result && result.state !== "unavailable") return result;
      }
      return { state: "unavailable" };
    }
    const node = nodes[0];
    if (!node) return reply.code(503).send();
    // A lost service reply preserves the writer until guest release.
    const claim = await reserveTerminal(req.principal, sessionId, command.id);
    if (typeof claim === "number") return reply.code(claim).send();
    if (claim.request.sandboxScope !== sandboxScope) {
      await abandonSandbox(sessionId, claim.token);
      return reply.code(409).send();
    }
    if (!(await updateTerminal(claim, { type: "service" }))) return reply.code(409).send();
    const { id, target, workCheckpoint, workspaceVersion } = claim.request;
    const result = await invoke(node.endpoint, {
      command,
      sandboxScope: claim.request.sandboxScope,
      id,
      sessionId: claim.workspaceKey,
      target,
      workCheckpoint,
      workspaceVersion,
    }).catch(() => undefined);
    const expected = command.action === "start" ? "started" : "stopped";
    if (
      result &&
      [expected, "conflict", "unavailable"].includes(result.state) &&
      (await updateTerminal(claim, { type: "closed" }))
    )
      return result;
    await deferInspection(sessionId, claim.token);
    return { state: "unknown" };
  });
}
