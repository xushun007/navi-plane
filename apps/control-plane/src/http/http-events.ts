import { httpEvent, submissionReceipt } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getRun } from "../infrastructure/postgres/session-queries.ts";
import { submitEvent } from "../infrastructure/postgres/store.ts";
import { agentCapabilities } from "../modules/scheduling/registry.ts";
import { localPrincipal } from "./identity.ts";

export function registerHttpEvents(app: FastifyInstance) {
  app.post("/v1/events", async (req, reply) => {
    // Anonymous local mode has no authenticated owner for inbound automation.
    if (req.principal.tenantId === localPrincipal.tenantId)
      return reply.code(403).send({ code: "AUTH_REQUIRED" });
    const event = httpEvent.parse(req.body);
    const target =
      "ref" in event && event.ref
        ? ((await agentCapabilities(event.ref))?.target ?? undefined)
        : null;
    const result = await submitEvent(req.principal, event, target);
    if (!result) return reply.code(404).send();
    if (typeof result === "string")
      return reply.code(result === "UNAVAILABLE" ? 503 : 409).send({ code: result });
    const receipt = submissionReceipt.parse(result.data);
    req.log.info({ runId: receipt.id, sessionId: receipt.sessionId }, "event.accepted");
    return reply.code(202).header("Location", `/v1/runs/${receipt.id}`).send(receipt);
  });

  app.get("/v1/runs/:id", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return (await getRun(req.principal, id)) ?? reply.code(404).send();
  });
}
