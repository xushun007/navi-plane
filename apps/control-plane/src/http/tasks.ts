import { taskAction, taskSpec } from "@navi/protocol/public";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { agentCapabilities } from "../modules/scheduling/registry.ts";
import { changeTask, createTask, getTask, tasks } from "../storage.ts";

const params = z.object({ id: z.uuid() });
function respond(reply: FastifyReply, result: undefined | string | { id: string }) {
  if (typeof result === "string") return reply.code(409).send({ code: result });
  return result ?? reply.code(404).send();
}
export function registerTasks(app: FastifyInstance) {
  app.get("/v1/tasks", (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return tasks(
      req.principal,
      z.strictObject({ before: z.uuid().optional() }).parse(req.query).before,
    );
  });
  app.get("/v1/tasks/:id", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return (await getTask(req.principal, params.parse(req.params).id)) ?? reply.code(404).send();
  });
  app.post("/v1/tasks", async (req, reply) => {
    const key = z.uuid().parse(req.headers["idempotency-key"]);
    const spec = taskSpec.parse(req.body);
    const target = spec.assigneeRef ? (await agentCapabilities(spec.assigneeRef))?.target : null;
    return respond(reply, await createTask(req.principal, key, spec, target));
  });
  app.post("/v1/tasks/:id/actions", async (req, reply) => {
    const id = params.parse(req.params).id;
    const key = z.uuid().parse(req.headers["idempotency-key"]);
    const input = taskAction.parse(req.body);
    const target =
      (input.action === "run" || input.action === "advise" || input.action === "assign") &&
      input.ref
        ? (await agentCapabilities(input.ref))?.target
        : null;
    return respond(reply, await changeTask(req.principal, id, key, input, target));
  });
}
