import { type FileInfo, fileInfo, type Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { visible } from "./guards.ts";

export async function insertRevision(
  tx: Transaction,
  original: string,
  version: number,
  file: FileInfo,
) {
  await tx.execute(sql`INSERT INTO html_revisions(original,version,file_id,sha256)
    VALUES (${original},${version},${file.id},${file.sha256})`);
}

// All version writers serialize on the original file. Read the chain in a
// separate statement after acquiring the lock to see any preceding commit.
export async function htmlHistory(
  tx: Pick<Transaction, "execute">,
  actor: Identity,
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

// Only the original output can anchor a history. Revisions never modify the run
// transcript or the SDK's view of an earlier tool result.
export function versions(
  actor: Identity,
  sessionId: string,
  fileId: string,
  edit?: { baseId: string; content: string },
) {
  return db.transaction(async (tx) => {
    const chain = await htmlHistory(tx, actor, sessionId, fileId, !!edit);
    if (!chain) return null;
    const { files, runId } = chain;
    const original = files[0];
    if (!edit) return files;
    const next = prepareFile(original.name, Buffer.from(edit.content), "output");
    const latest = files.at(-1);
    // A retry after a lost acknowledgement can observe its own committed content.
    if (latest?.sha256 === next.info.sha256) return files;
    if (latest?.id !== edit.baseId) return "conflict";
    const [busy] = await tx.execute(sql`SELECT id FROM runs WHERE "sessionId"=${sessionId}
        AND status='RUNNING' AND artifact->>'fileId'=${original.id}`);
    if (busy) return "busy";
    await persistFiles(sessionId, [next]);
    await insertFiles(tx, runId, [next]);
    await insertRevision(tx, fileId, files.length + 1, next.info);
    return [...files, next.info];
  });
}
