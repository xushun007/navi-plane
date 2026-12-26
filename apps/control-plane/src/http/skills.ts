import { skillActivation, skillInstall, skillPreview, skillSource } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { activate, readRevision, revisions } from "../infrastructure/postgres/skills.ts";
import { headers, probe } from "../modules/scheduling/registry.ts";

async function inspect(source: z.infer<typeof skillSource>) {
  const nodes = await probe();
  const packaged =
    "archive" in source ||
    ("assets" in source && source.assets) ||
    ("includeFiles" in source && source.includeFiles);
  const node = nodes.find((n) => n?.skillImport && (!packaged || n.skillPackages));
  if (!node) return;
  try {
    const response = await fetch(`${node.endpoint}/skills/inspect`, {
      method: "POST",
      headers,
      body: JSON.stringify(source),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const result = skillPreview.parse(await response.json());
    if (
      (source.repo === "local" && result.commit !== result.profile.version) ||
      ("includeFiles" in source &&
        source.includeFiles &&
        !("includeFiles" in result && result.includeFiles)) ||
      result.repo !== source.repo ||
      result.path !== source.path ||
      (source.commit && source.commit !== result.commit)
    )
      return;
    if (
      nodes.some((n) => n?.target?.extensions?.skills?.some((s) => s.name === result.profile.name))
    )
      return;
    return result;
  } catch {
    return;
  }
}
export function registerSkills(app: FastifyInstance) {
  app.get("/v1/skills/:id", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    reply.header("Cache-Control", "private, no-store");
    return (await readRevision(req.principal, id)) ?? reply.code(404).send();
  });
  app.get("/v1/skills", (req) => revisions(req.principal));
  app.post("/v1/skills/preview", async (req, reply) => {
    const preview = await inspect(skillSource.parse(req.body));
    return preview ?? reply.code(422).send();
  });
  app.post("/v1/skills/install", async (req, reply) => {
    const { profile, previous, ...source } = skillInstall.parse(req.body);
    const checked = await inspect(source);
    if (
      !checked ||
      checked.profile.version !== profile.version ||
      checked.profile.name !== profile.name ||
      checked.profile.description !== profile.description
    )
      return reply.code(422).send();
    return (await activate(req.principal, checked, previous)) ?? reply.code(409).send();
  });
  app.post("/v1/skills/activate", async (req, reply) => {
    const { id, previous } = skillActivation.parse(req.body);
    return (await activate(req.principal, id, previous)) ?? reply.code(409).send();
  });
}
