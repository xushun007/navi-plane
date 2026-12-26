import { createHash, randomUUID } from "node:crypto";
import type { FileInfo } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { artifacts } from "../files/artifacts.ts";
import type { Transaction } from "./database.ts";

export function prepareFile(name: string, data: Buffer, kind: FileInfo["kind"]) {
  const info: FileInfo = {
    name,
    id: randomUUID(),
    kind,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  return { info, data };
}
type PreparedFile = ReturnType<typeof prepareFile>;
export async function persistFiles(sessionId: string, files: PreparedFile[]) {
  for (const { info, data } of files) await artifacts.put({ sessionId, ...info }, data);
}
export async function insertFiles(tx: Transaction, id: string, files: PreparedFile[]) {
  for (const { info } of files)
    await tx.execute(
      sql`INSERT INTO run_files(id,run_id,name,bytes,sha256) VALUES (${info.id},${id},${info.name},${info.bytes},${info.sha256})`,
    );
}
