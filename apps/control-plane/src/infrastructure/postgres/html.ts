import type { FileInfo, Identity as Principal } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { htmlHistory } from "./artifact-queries.ts";
import { db, type Transaction } from "./database.ts";

import { insertFiles, persistFiles, prepareFile } from "./files.ts";

export async function insertRevision(
  tx: Transaction,
  original: string,
  version: number,
  file: FileInfo,
) {
  await tx.execute(sql`INSERT INTO html_revisions(original,version,file_id,sha256)
    VALUES (${original},${version},${file.id},${file.sha256})`);
}

// Only the original output can anchor a history. Revisions never modify the run
// transcript or the SDK's view of an earlier tool result.
export function versions(
  actor: Principal,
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
