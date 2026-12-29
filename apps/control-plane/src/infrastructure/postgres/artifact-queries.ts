import type { Identity as Principal } from "@navi/protocol/public";
import { fileError, fileInfo, projectHistory, webProject } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { artifacts } from "../files/artifacts.ts";
import { db, type Transaction } from "./database.ts";
import { visible } from "./guards.ts";

async function fileRecord(
  actor: Principal,
  sessionId: string,
  fileId: string,
  publishedOnly = false,
  reader: Pick<Transaction, "execute"> = db,
) {
  const [file] = await reader.execute(
    sql`SELECT f.id,f.bytes,f.sha256,f.name,s.id AS session FROM run_files f JOIN runs r ON f.run_id=r.id JOIN sessions s ON s.id=r."sessionId" WHERE ${visible(actor)} AND r."sessionId"=${sessionId} AND f.id=${fileId}
    ${publishedOnly ? sql`AND r.status='SUCCEEDED' AND EXISTS (SELECT FROM jsonb_array_elements(r.files) item WHERE item->>'id'=f.id::text AND item->>'kind'='output')` : sql``}`,
  );
  if (!file || typeof file.name !== "string") return null;
  return {
    name: file.name,
    key: {
      sessionId: String(file.session),
      id: String(file.id),
      bytes: Number(file.bytes),
      sha256: String(file.sha256),
    },
  };
}

export async function download(
  actor: Principal,
  sessionId: string,
  fileId: string,
  publishedOnly = false,
) {
  const file = await fileRecord(actor, sessionId, fileId, publishedOnly);
  return file && { name: file.name, data: await artifacts.get(file.key) };
}

export async function taskInput(
  tx: Transaction,
  actor: Principal,
  sessionId: string,
  fileId: string,
  sha256: string,
) {
  const file = await fileRecord(actor, sessionId, fileId, true, tx);
  if (!file || file.key.sha256 !== sha256 || fileError(file.name, file.key.bytes)) return null;
  // Artifact storage verifies length and digest. A missing or corrupt file must
  // block this task without rolling back the scheduler's blocked transition.
  const data = await artifacts.get(file.key).catch(() => null);
  return data && { name: file.name, data: data.toString("base64") };
}

// All version writers serialize on the original file. Read the chain in a
// separate statement after acquiring the lock to see any preceding commit.
export async function htmlHistory(
  tx: Pick<Transaction, "execute">,
  actor: Principal,
  sessionId: string,
  fileId: string,
  lock = false,
) {
  const [root] = await tx.execute(sql`
      SELECT item AS metadata, f.run_id FROM run_files f
      JOIN runs r ON r.id=f.run_id JOIN sessions s ON s.id=r."sessionId"
      CROSS JOIN LATERAL jsonb_array_elements(r.files) item
      WHERE f.id=${fileId} AND s.id=${sessionId} AND ${visible(actor)}
        AND item->>'id'=f.id::text AND item->>'kind'='output'
        AND NOT (item ? 'originalId') AND lower(right(f.name,5))='.html' AND r.status='SUCCEEDED'
      ${lock ? sql`FOR UPDATE OF f` : sql``}`);
  if (!root) return null;
  const original = fileInfo.parse(root.metadata);
  const rows = await tx.execute(sql`
      SELECT f.id,f.name,f.bytes,'output' AS kind,v.sha256
      FROM html_revisions v JOIN run_files f ON f.id=v.file_id
      WHERE v.original=${fileId} ORDER BY v.version`);
  const files = [original, ...rows.map((row) => fileInfo.parse(row))];
  return { files, runId: String(root.run_id) };
}

export async function projectChain(
  tx: Transaction,
  actor: Principal,
  sessionId: string,
  fileId: string,
  lock = false,
) {
  const [original] = await tx.execute(sql`SELECT r.files,r.id FROM sessions s
      JOIN runs r ON r."sessionId"=s.id JOIN run_files f ON f.run_id=r.id
      WHERE NOT (coalesce(r.artifact,'{}'::jsonb) ? 'projectVersion') AND ${visible(actor)} AND s.id=${sessionId} AND f.id=${fileId} AND r.status='SUCCEEDED'
      ${lock ? sql`FOR UPDATE OF s` : sql``}`);
  if (!original) return null;
  const source = webProject(fileInfo.array().parse(original.files), sessionId);
  if (source?.file.id !== fileId) return null;
  const revisions = await tx.execute(
    sql`SELECT files FROM project_revisions WHERE original=${fileId} ORDER BY version`,
  );
  const history = projectHistory.parse([source.project, ...revisions.map((r) => r.files)]);
  return { sessionId, history, entry: source.file.name, runId: String(original.id), fileId };
}
