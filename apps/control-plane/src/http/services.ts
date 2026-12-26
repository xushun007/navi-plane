import type { ServiceRequest } from "@navi/protocol/internal";
import { serviceAction, serviceReply } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  readSandbox,
  reserveTerminal,
  updateTerminal,
} from "../infrastructure/postgres/sandbox.ts";
import { candidatesFor, headers } from "../modules/scheduling/registry.ts";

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
    const nodes = await candidatesFor(row.target);
    if (command.action === "list" || command.action === "logs") {
      const request = {
        sessionId,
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
    // Reuse terminal admission for a bounded operation. Never retry a mutation
    // or release the reservation early when transport or execution is uncertain.
    const claim = await reserveTerminal(req.principal, sessionId, command.id);
    if (typeof claim === "number") return reply.code(claim).send();
    if (!(await updateTerminal(claim, { type: "start" }))) return reply.code(409).send();
    const { id, target, workCheckpoint, workspaceVersion } = claim.request;
    try {
      const result = await invoke(node.endpoint, {
        command,
        id,
        sessionId,
        target,
        workCheckpoint,
        workspaceVersion,
      });
      const expected = command.action === "start" ? "started" : "stopped";
      if (
        ![expected, "conflict", "unavailable"].includes(result.state) ||
        !(await updateTerminal(claim, { type: "closed" }))
      )
        return { state: "unknown" };
      return result;
    } catch {
      return { state: "unknown" };
    }
  });
}
