import { parallelInput, scheduledImpact, workspaceGit } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { agentCapabilities } from "../modules/scheduling/registry.ts";
import {
  changeWorkspace,
  createWorkspace,
  listPairs,
  listWorkspaces,
  startPair,
} from "../storage.ts";

const params = z.strictObject({ id: z.uuid() });
const create = z.strictObject({ ref: z.string().length(64), git: workspaceGit.optional() });
export function registerWorkspaceCatalog(app: FastifyInstance) {
  const base = "/v1/workspaces";
  app.get(`${base}/:id/parallel`, (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return listPairs(
      req.principal,
      params.parse(req.params).id,
      z.uuid().optional().parse(req.headers["idempotency-key"]),
    );
  });
  app.post(`${base}/:id/parallel`, async (req, reply) => {
    const result = await startPair(
      req.principal,
      params.parse(req.params).id,
      z.uuid().parse(req.headers["idempotency-key"]),
      parallelInput.parse(req.body),
    );
    if (typeof result === "string") return reply.code(409).send({ code: result });
    return result ?? reply.code(404).send();
  });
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
      const swap =
        action === "sessions" && req.body && Object.keys(req.body).length
          ? z
              .strictObject({
                requestId: z.uuid(),
                fromSessionId: z.uuid(),
                acknowledged: scheduledImpact.optional(),
                sessionId: z.uuid().optional(),
              })
              .parse(req.body)
          : undefined;
      if (!swap && action !== "git") z.strictObject({}).parse(req.body ?? {});
      const result = await changeWorkspace(
        req.principal,
        id,
        action === "git" ? workspaceGit.parse(req.body) : action,
        swap,
      );
      if (typeof result === "string") return reply.code(409).send({ code: result });
      if (result && "impact" in result) return reply.code(409).send(result);
      return result ?? reply.code(404).send();
    });
  }
}
