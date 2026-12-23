import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Artifact, FileInfo, Step, Upload } from "@navi/protocol";
import { execution, type Run, run, session, type Target, type Usage } from "@navi/protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const client = postgres(process.env.DATABASE_URL || "postgres://navi@127.0.0.1:55437/postgres");
const db = drizzle(client);
for (const file of ["001.sql", "002.sql", "003.sql", "004.sql", "005.sql"])
  await client.unsafe(await readFile(new URL(file, import.meta.url), "utf8"));
const now = sql`extract(epoch from clock_timestamp())*1000`;
// Only a single control process is supported in the demo.
await db.execute(
  sql`UPDATE runs SET status='FAILED', finished=${now}, sequence=sequence+1 WHERE status='RUNNING'`,
);

export const listSessions = async () =>
  session
    .array()
    .parse(await db.execute(sql`SELECT id,title,target FROM sessions ORDER BY updated DESC`));
export const createSession = async (target: Target) =>
  session.parse(
    (
      await db.execute(
        sql`INSERT INTO sessions(title,target) VALUES ('新会话',${target ? JSON.stringify(target) : null}::jsonb) RETURNING *`,
      )
    )[0],
  );
export const history = async (id: string) =>
  run
    .array()
    .parse(await db.execute(sql`SELECT * FROM runs WHERE "sessionId"=${id} ORDER BY started`));
export const getRun = async (id: string) => {
  const [row] = await db.execute(sql`SELECT * FROM runs WHERE id=${id}`);
  return row ? run.parse(row) : undefined;
};
export const markThinking = (id: string, durationMs: number | null) =>
  db.execute(
    sql`UPDATE runs SET thinking=coalesce(thinking,'{}'::jsonb) || ${JSON.stringify({ durationMs })}::jsonb,sequence=sequence+1 WHERE id=${id} AND status='RUNNING'`,
  );
export const append = async (id: string, chunk: string, field: "delta" | "thinking.delta") =>
  field === "thinking.delta"
    ? db.execute(
        sql`UPDATE runs SET thinking=jsonb_set(thinking,'{text}',to_jsonb(coalesce(thinking->>'text','') || ${chunk}::text)),sequence=sequence+1 WHERE id=${id} AND status='RUNNING' AND thinking IS NOT NULL RETURNING id`,
      )
    : db.execute(
        sql`UPDATE runs SET answer=answer || ${chunk}, sequence=sequence+1 WHERE id=${id} AND status='RUNNING' RETURNING id`,
      );
export async function finish(
  id: string,
  status: "FAILED" | "CANCELLED",
  failure: string | null = null,
) {
  await db.execute(
    sql`UPDATE runs SET status=${status},failure=${failure},finished=${now},sequence=sequence+1 WHERE id=${id} AND status='RUNNING'`,
  );
}

function prepareFile(name: string, data: Buffer, kind: FileInfo["kind"]) {
  const info: FileInfo = {
    name,
    id: randomUUID(),
    kind,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  return { info, data };
}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function insertFiles(tx: Transaction, id: string, files: ReturnType<typeof prepareFile>[]) {
  for (const { info, data } of files)
    await tx.execute(
      sql`INSERT INTO run_files(id,run_id,name,data) VALUES (${info.id},${id},${info.name},${data})`,
    );
}
export async function download(sessionId: string, fileId: string) {
  const [file] = await db.execute(
    sql`SELECT f.data,f.name FROM run_files f JOIN runs r ON f.run_id=r.id WHERE r."sessionId"=${sessionId} AND f.id=${fileId}`,
  );
  if (!file || typeof file.name !== "string" || !Buffer.isBuffer(file.data)) return null;
  return { name: file.name, data: file.data };
}
export async function updateSteps(id: string, steps: Step[]) {
  await db.execute(
    sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb,sequence=sequence+1 WHERE id=${id} AND status='RUNNING'`,
  );
}
export const submit = (id: string, text: string, key: string, files: Upload[] = []) =>
  db.transaction(async (tx) => {
    const [parent] = await tx.execute(
      sql`SELECT target,sdk_id FROM sessions WHERE id=${id} FOR UPDATE`,
    );
    if (!parent) return null;
    const [existing] = await tx.execute(
      sql`SELECT * FROM runs WHERE "sessionId"=${id} AND request_key=${key}`,
    );
    const inputs = files.map((file) =>
      prepareFile(file.name, Buffer.from(file.data, "base64"), "input"),
    );
    const metadata = inputs.map((file) => file.info);
    if (existing) {
      const data = run.parse(existing);
      const prior = data.files.filter((file) => file.kind === "input");
      if (
        prior.length !== metadata.length ||
        prior.some(
          (file, i) => file.sha256 !== metadata[i].sha256 || file.name !== metadata[i].name,
        )
      )
        return false;
      return { data, input: null };
    }
    const [created] = await tx.execute(
      sql`INSERT INTO runs("sessionId",request_key,text,files) VALUES (${id},${key},${text},${JSON.stringify(metadata)}::jsonb) ON CONFLICT DO NOTHING RETURNING *`,
    );
    if (!created) return false;
    const data = run.parse(created);
    await insertFiles(tx, data.id, inputs);
    await tx.execute(
      sql`UPDATE sessions SET updated=now(), title=CASE WHEN title='新会话' THEN left(${text},32) ELSE title END WHERE id=${id}`,
    );
    return {
      data,
      input: execution.parse({
        sessionId: id,
        files,
        text,
        target: parent.target,
        resume: parent.sdk_id,
      }),
    };
  });

export async function succeed(
  id: string,
  sdkId: string | null,
  usage?: Usage,
  artifacts: Artifact[] = [],
) {
  const outputs = artifacts.map((file) =>
    prepareFile(file.name, Buffer.from(file.content), "output"),
  );
  await db.transaction(async (tx) => {
    const [completed] = await tx.execute(
      sql`UPDATE runs SET status='SUCCEEDED',files=files || ${JSON.stringify(outputs.map((output) => output.info))}::jsonb,usage=${usage ? JSON.stringify(usage) : null}::jsonb,finished=${now},sequence=sequence+1 WHERE id=${id} AND status='RUNNING' RETURNING "sessionId"`,
    );
    if (completed) await insertFiles(tx, id, outputs);
    if (completed && sdkId)
      await tx.execute(sql`UPDATE sessions SET sdk_id=${sdkId} WHERE id=${completed.sessionId}`);
  });
}

export async function saveFeedback(id: string, value: Run["feedback"]) {
  const [row] = await db.execute(
    sql`UPDATE runs SET feedback=${value},sequence=sequence+1 WHERE id=${id} AND status='SUCCEEDED' RETURNING *`,
  );
  return row ? run.parse(row) : null;
}
