import type { Identity as Principal } from "@navi/protocol/public";
import {
  personalSkills,
  skillPreview,
  skillRecord,
  skillRevision,
  type Target,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { db } from "./database.ts";

const owner = (actor: Principal) => sql`tenant_id=${actor.tenantId} AND owner_id=${actor.ownerId}`;
const record = sql`revision||jsonb_build_object('id',id,'active',active,'hasAssets',assets IS NOT NULL)`;

// Pin public metadata in the same statement that creates the session. The
// immutable body stays in one owner-scoped row across upgrades and rollbacks.
export function snapshotSkills(actor: Principal, target: Target) {
  if (!target || target.agent) return sql`NULL`;
  return sql`(SELECT jsonb_agg(${record} ORDER BY name) FROM personal_skills WHERE ${owner(actor)} AND active)`;
}
export async function revisions(actor: Principal, activeOnly = false) {
  const rows =
    await db.execute(sql`SELECT ${record} AS data FROM personal_skills WHERE ${owner(actor)}
 ${activeOnly ? sql`AND active` : sql``} ORDER BY name,installed_at DESC`);
  return rows.map((row) => skillRecord.parse(row.data));
}
export async function readRevision(actor: Principal, id: string) {
  const [row] = await db.execute(
    sql`SELECT revision,content,assets FROM personal_skills WHERE ${owner(actor)} AND id=${id}`,
  );
  if (!row) return;
  return skillPreview.parse({
    ...skillRevision.parse(row.revision),
    content: row.content,
    ...(row.assets != null && { assets: row.assets }),
  });
}
export async function invocation(
  actor: Principal,
  snapshot: unknown,
  text: string,
  target: Target,
  disabled: string[],
) {
  if (!target || target.agent || !snapshot) return;
  const name = /^\/([a-z0-9-]+)(?:\s|$)/.exec(text.trimStart())?.[1];
  if (!name || target.extensions?.skills?.some((s) => s.name === name)) return;
  const skill = personalSkills.parse(snapshot).find((s) => s.profile.name === name);
  if (!skill || disabled.includes(skill.profile.version)) return;
  const pinned = await readRevision(actor, skill.id);
  if (!pinned || pinned.profile.version !== skill.profile.version || pinned.profile.name !== name)
    throw new Error("Missing pinned skill");
  return pinned;
}

export async function activate(
  actor: Principal,
  source: string | z.infer<typeof skillPreview>,
  previous: string | null,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([actor.tenantId, actor.ownerId])}, 83))`,
    );
    const rows = await tx.execute(
      sql`SELECT ${record} AS data FROM personal_skills WHERE ${owner(actor)}`,
    );
    const all = rows.map((row) => skillRecord.parse(row.data));
    const selected = typeof source === "string" ? all.find((s) => s.id === source) : source;
    if (!selected) return;
    const { profile, repo, path, commit } = selected;
    const existing = all.filter((s) => s.profile.name === profile.name);
    const current = existing.find((s) => s.active);
    if (existing.some((s) => s.repo !== repo || s.path !== path)) return;
    const includeFiles = "includeFiles" in selected && selected.includeFiles;
    const known = existing.find(
      (s) =>
        s.commit === commit &&
        Boolean("includeFiles" in s && s.includeFiles) === Boolean(includeFiles),
    );
    if (known && known.profile.version !== profile.version) return;
    if (known?.active) return known;
    if (
      (current?.id ?? null) !== previous ||
      (!current && all.filter((s) => s.active).length >= 16)
    )
      return;
    if (!known && all.length >= 128) return;
    if (current)
      await tx.execute(
        sql`UPDATE personal_skills SET active=false WHERE ${owner(actor)} AND id=${current.id}`,
      );
    if (known) {
      await tx.execute(
        sql`UPDATE personal_skills SET active=true WHERE ${owner(actor)} AND id=${known.id}`,
      );
      return { ...known, active: true };
    }
    if (typeof source === "string") throw new Error("Missing revision");
    const [inserted] =
      await tx.execute(sql`INSERT INTO personal_skills(tenant_id,owner_id,name,revision,content,assets,active)
 VALUES(${actor.tenantId},${actor.ownerId},${profile.name},${JSON.stringify({ repo, path, commit, profile, ...(includeFiles && { includeFiles }) })}::jsonb,${source.content},${source.assets ? JSON.stringify(source.assets) : null}::jsonb,true)
 RETURNING ${record} AS data`);
    return skillRecord.parse(inserted.data);
  });
}
