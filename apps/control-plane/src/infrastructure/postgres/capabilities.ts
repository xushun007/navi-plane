import { activity, type Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db } from "./database.ts";
import { visible } from "./guards.ts";

export async function setSkillPreference(actor: Identity, version: string, enabled: boolean) {
  const { tenantId, ownerId } = actor;
  await db.execute(
    enabled
      ? sql`DELETE FROM disabled_skills WHERE tenant_id=${tenantId} AND owner_id=${ownerId} AND version=${version}`
      : sql`INSERT INTO disabled_skills(tenant_id,owner_id,version) VALUES(${tenantId},${ownerId},${version}) ON CONFLICT DO NOTHING`,
  );
}

export async function recentActivity(actor: Identity) {
  // Never return raw arguments, file names, commands, output or provider errors.
  const rows = await db.execute(sql`WITH recent AS (
 SELECT r.steps,r.started,r.status,r.id FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(actor)} AND r.steps<>'[]'::jsonb ORDER BY r.started DESC,r.id LIMIT 100
 )
 SELECT item->>'id' AS id,item->>'tool' AS tool,
 CASE WHEN item->>'tool' IN ('skill','mcp') THEN item->>'name' END AS name,
 CASE WHEN item->>'status'='running' AND r.status<>'RUNNING' THEN 'interrupted' ELSE item->>'status' END AS status,
 CASE WHEN item ? 'started' AND item ? 'finished' THEN greatest(0,(item->>'finished')::float8-(item->>'started')::float8) END AS "durationMs",
 (item->>'exitCode')::int AS "exitCode",coalesce((item->>'started')::float8,r.started::float8) AS time
 FROM recent r CROSS JOIN LATERAL jsonb_array_elements(r.steps) WITH ORDINALITY AS steps(item,ord)
 ORDER BY r.started DESC,r.id,ord DESC LIMIT 100`);
  return activity.parse([...rows]);
}

export async function disabledSkills(actor: Identity) {
  const rows = await db.execute<{ version: string }>(
    sql`SELECT version FROM disabled_skills WHERE tenant_id=${actor.tenantId} AND owner_id=${actor.ownerId}`,
  );
  return rows.map((r) => r.version);
}
