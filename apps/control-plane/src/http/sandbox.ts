import { sandboxAction } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { inspectSandbox, manageSandbox } from "../modules/sandboxes/lifecycle.ts";

const params = z.object({ id: z.uuid() });

export function registerSandbox(app: FastifyInstance) {
  app.route({
    method: ["GET", "POST"],
    url: "/v1/sessions/:id/sandbox",
    async handler(request, reply) {
      const { id } = params.parse(request.params);
      const result =
        request.method === "POST"
          ? await manageSandbox(id, {
              actor: request.principal,
              command: sandboxAction.parse(request.body),
            })
          : await inspectSandbox(request.principal, id);
      if (typeof result === "number") return reply.code(result).send();
      return result;
    },
  });
}
