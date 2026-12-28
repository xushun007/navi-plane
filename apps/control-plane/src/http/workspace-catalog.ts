import { workspaceGit } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { agentCapabilities } from "../modules/scheduling/registry.ts";
import { changeWorkspace, createWorkspace, listWorkspaces } from "../storage.ts";

const params = z.strictObject({ id: z.uuid() });
const create = z.strictObject({ ref: z.string().length(64), git: workspaceGit.optional() });
export function registerWorkspaceCatalog(app: FastifyInstance) {
  const base = "/v1/workspaces";
  app.get(base, (req) => listWorkspaces(req.principal));
  app.get(`${base}/:id`, async (req, reply) => {
    const [info] = await listWorkspaces(req.principal, params.parse(req.params).id);
    return info ?? reply.code(404).send();
  });
  app.post(base, async (req, reply) => {
    const { ref, git } = create.parse(req.body);
    const selected = (await agentCapabilities(ref))?.target;
    if (!selected || selected.ref !== ref) return reply.code(503).send();
    return (
      (await createWorkspace(req.principal, selected, git)) ??
      reply.code(409).send({ code: "WORKSPACE_UNAVAILABLE" })
    );
  });
  for (const action of ["archive", "resume", "sessions", "git"] as const) {
    app.post(`${base}/:id/${action}`, async (req, reply) => {
      const { id } = params.parse(req.params);
      if (action !== "git") z.strictObject({}).parse(req.body ?? {});
      const result = await changeWorkspace(
        req.principal,
        id,
        action === "git" ? workspaceGit.parse(req.body) : action,
      );
      if (typeof result === "string") return reply.code(409).send({ code: result });
      return result ?? reply.code(404).send();
    });
  }
}
