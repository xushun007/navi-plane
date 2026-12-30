import { createHash } from "node:crypto";
import { type Identity, type ProjectInput, projectRecord } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { ownedBy } from "./guards.ts";

export async function ownsProject(tx: Transaction, actor: Identity, id: string) {
  const [row] = await tx.execute(sql`SELECT id FROM projects WHERE id=${id} AND ${ownedBy(actor)}`);
  return !!row;
}

const record = sql`body || jsonb_build_object('id',id) AS data`;
export async function listProjects(actor: Identity) {
  const rows = await db.execute(
    sql`SELECT ${record} FROM projects WHERE ${ownedBy(actor)} ORDER BY body->>'name',id`,
  );
  return rows.map((row) => projectRecord.parse(row.data));
}
export async function createProject(actor: Identity, key: string, input: ProjectInput) {
  const body = JSON.stringify(input);
  const hash = createHash("sha256").update(body).digest("hex");
  const [row] =
    await db.execute(sql`INSERT INTO projects(tenant_id,owner_id,creation_key,creation_hash,body)
    VALUES(${actor.tenantId},${actor.ownerId},${key},${hash},${body}::jsonb)
    ON CONFLICT (tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key
    WHERE projects.creation_hash=excluded.creation_hash RETURNING ${record}`);
  return row && projectRecord.parse(row.data);
}
export async function updateProject(actor: Identity, id: string, input: ProjectInput) {
  const [row] = await db.execute(sql`UPDATE projects SET body=${JSON.stringify(input)}::jsonb
    WHERE id=${id} AND ${ownedBy(actor)} RETURNING ${record}`);
  return row && projectRecord.parse(row.data);
}
