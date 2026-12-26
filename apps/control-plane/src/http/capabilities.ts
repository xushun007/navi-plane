import { activity, mcpCheck, skillPreference } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { revisions } from "../infrastructure/postgres/skills.ts";
import { db, disabledSkills, visible } from "../infrastructure/postgres/store.ts";
import { agentCapabilities, candidatesFor, headers } from "../modules/scheduling/registry.ts";
import { registerSkills } from "./skills.ts";

export function registerCapabilities(app: FastifyInstance) {
  registerSkills(app);
  app.get("/v1/capabilities", async (req, reply) => {
    const current = await agentCapabilities();
    if (!current) return reply.code(503).send();
    const disabled = await disabledSkills(req.principal);
    const personalSkills = await revisions(req.principal, true);
    return {
      ...current,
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
    const { tenantId, ownerId } = req.principal;
    await db.execute(
      enabled
        ? sql`DELETE FROM disabled_skills WHERE tenant_id=${tenantId} AND owner_id=${ownerId} AND version=${version}`
        : sql`INSERT INTO disabled_skills(tenant_id,owner_id,version) VALUES(${tenantId},${ownerId},${version}) ON CONFLICT DO NOTHING`,
    );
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
      const { connected } = z.object({ connected: z.boolean() }).parse(await response.json());
      return { connected, durationMs: Math.round(performance.now() - started) };
    } catch {
      return reply.code(503).send();
    }
  });
  app.get("/v1/capabilities/activity", async (req) => {
    // Never return raw arguments, file names, commands, output or provider errors.
    const rows = await db.execute(sql`WITH recent AS (
 SELECT r.steps,r.started,r.status,r.id FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(req.principal)} AND r.steps<>'[]'::jsonb ORDER BY r.started DESC,r.id LIMIT 100
 )
 SELECT item->>'id' AS id,item->>'tool' AS tool,
 CASE WHEN item->>'tool' IN ('skill','mcp') THEN item->>'name' END AS name,
 CASE WHEN item->>'status'='running' AND r.status<>'RUNNING' THEN 'interrupted' ELSE item->>'status' END AS status,
 CASE WHEN item ? 'started' AND item ? 'finished' THEN greatest(0,(item->>'finished')::float8-(item->>'started')::float8) END AS "durationMs",
 (item->>'exitCode')::int AS "exitCode",coalesce((item->>'started')::float8,r.started::float8) AS time
 FROM recent r CROSS JOIN LATERAL jsonb_array_elements(r.steps) WITH ORDINALITY AS steps(item,ord)
 ORDER BY r.started DESC,r.id,ord DESC LIMIT 100`);
    return activity.parse([...rows]);
  });
}
