import { projectInput } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createProject, listProjects, updateProject } from "../storage.ts";

export function registerProjects(app: FastifyInstance) {
  app.get("/v1/projects", (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return listProjects(req.principal);
  });
  app.post("/v1/projects", async (req, reply) => {
    const key = z.uuid().parse(req.headers["idempotency-key"]);
    return (
      (await createProject(req.principal, key, projectInput.parse(req.body))) ??
      reply.code(409).send({ code: "KEY_CONFLICT" })
    );
  });
  app.put("/v1/projects/:id", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return (
      (await updateProject(req.principal, id, projectInput.parse(req.body))) ??
      reply.code(404).send()
    );
  });
}
