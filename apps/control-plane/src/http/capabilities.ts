import { mcpCheck, mcpProbe, registryQuery, skillPreference } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { recentActivity, setSkillPreference } from "../infrastructure/postgres/capabilities.ts";
import { revisions } from "../infrastructure/postgres/skills.ts";
import { disabledSkills } from "../infrastructure/postgres/store.ts";
import { searchRegistry } from "../modules/registry-search.ts";
import { agentCapabilities, candidatesFor, headers } from "../modules/scheduling/registry.ts";
import { registerSkills } from "./skills.ts";

export function registerCapabilities(app: FastifyInstance) {
  registerSkills(app);
  app.post("/v1/capabilities/registry", async (req, reply) => {
    const query = registryQuery.parse(req.body);
    try {
      return await searchRegistry(query);
    } catch {
      return reply.code(503).send();
    }
  });
  app.get("/v1/capabilities", async (req, reply) => {
    const current = await agentCapabilities();
    if (!current) return reply.code(503).send();
    const disabled = await disabledSkills(req.principal);
    const personalSkills = await revisions(req.principal, true);
    return {
      ...current,
      registrySearch: true,
      ...(personalSkills.length && { personalSkills }),
      ...(disabled.length && { disabledSkills: disabled }),
    };
  });
  app.put("/v1/capabilities/skill", async (req, reply) => {
    const { version, enabled } = skillPreference.parse(req.body);
    const current = await agentCapabilities();
    if (!current) return reply.code(503).send();
    const targets = [current.target, ...(current.defaults ?? []), ...current.agents];
    if (
      !(await revisions(req.principal)).some((s) => s.profile.version === version) &&
      !targets.some((t) => (t?.agent ?? t?.extensions)?.skills?.some((s) => s.version === version))
    )
      return reply.code(404).send();
    await setSkillPreference(req.principal, version, enabled);
    return { version, enabled };
  });
  app.post("/v1/capabilities/check", async (req, reply) => {
    const check = mcpCheck.parse(req.body);
    const target = (await agentCapabilities(check.ref))?.target;
    if (
      !target ||
      !(target.agent ?? target.extensions)?.mcp?.some((s) => s.version === check.version)
    )
      return reply.code(404).send();
    const [node] = await candidatesFor(target);
    if (!node) return reply.code(503).send();
    const started = performance.now();
    try {
      const response = await fetch(`${node.endpoint}/mcp/check`, {
        method: "POST",
        headers,
        redirect: "error",
        body: JSON.stringify(check),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return reply.code(503).send();
      }
      const result = mcpProbe.parse(await response.json());
      const allowed = (target.agent ?? target.extensions)?.mcp?.find(
        (s) => s.version === check.version,
      )?.tools;
      if (result.inputs?.some((t) => !allowed?.includes(t.name))) return reply.code(503).send();
      return { ...result, durationMs: Math.round(performance.now() - started) };
    } catch {
      return reply.code(503).send();
    }
  });
  app.get("/v1/capabilities/activity", async (req) => {
    return recentActivity(req.principal);
  });
}
