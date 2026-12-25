import { createHash, randomUUID } from "node:crypto";
import type { FileInfo, Identity } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { artifacts } from "../files/artifacts.ts";
import { db, type Transaction } from "./database.ts";
import { visible } from "./guards.ts";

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

export async function download(actor: Identity, sessionId: string, fileId: string) {
  const [file] = await db.execute(
    sql`SELECT f.id,f.bytes,f.sha256,f.name,s.id AS session FROM run_files f JOIN runs r ON f.run_id=r.id JOIN sessions s ON s.id=r."sessionId" WHERE ${visible(actor)} AND r."sessionId"=${sessionId} AND f.id=${fileId}`,
  );
  if (!file || typeof file.name !== "string") return null;
  const data = await artifacts.get({
    sessionId: String(file.session),
    id: String(file.id),
    bytes: Number(file.bytes),
    sha256: String(file.sha256),
  });
  return { name: file.name, data };
}
