import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Artifact, FileInfo, Step, Upload } from "@navi/protocol";
import { execution, type Run, run, session, type Target, type Usage } from "@navi/protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const client = postgres(process.env.DATABASE_URL || "postgres://navi@127.0.0.1:55437/postgres");
const db = drizzle(client);
await client.begin(async (tx) => {
  await tx`SELECT pg_advisory_xact_lock(4311006)`;
  for (const file of ["001.sql", "002.sql", "003.sql", "004.sql", "005.sql", "006.sql"])
    await tx.unsafe(await readFile(new URL(file, import.meta.url), "utf8"));
});
export const closeStore = () => client.end();
const now = sql`extract(epoch from clock_timestamp())*1000`;
export type Lease = { id: string; fence: string };
const deadline = sql`clock_timestamp()+interval '15 seconds'`;
const owned = (lease: Lease) =>
  sql`id=${lease.id} AND status='RUNNING' AND fence=${lease.fence} AND lease_until>clock_timestamp()`;

export async function claim(id?: string): Promise<Lease | undefined> {
  const [row] = await db.execute(sql`WITH candidate AS (
 SELECT id FROM runs WHERE status='RUNNING' AND NOT dispatched
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 ${id ? sql`AND id=${id}` : sql.raw("")}
 ORDER BY started,id LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE runs r SET fence=fence+1,lease_until=${deadline}
 FROM candidate WHERE r.id=candidate.id RETURNING r.id,r.fence::text`);
  if (row) return { id: String(row.id), fence: String(row.fence) };
}

export async function loadInput(lease: Lease) {
  const [row] = await db.execute(sql`SELECT r.*,s.target,s.sdk_id FROM
 (SELECT * FROM runs WHERE ${owned(lease)} AND NOT dispatched) r
 JOIN sessions s ON s.id=r."sessionId"`);
  if (!row) return;
  const data = run.parse(row);
  const files: Upload[] = [];
  for (const info of data.files) {
    const file = await download(data.sessionId, info.id);
    if (
      !file ||
      info.kind !== "input" ||
      file.name !== info.name ||
      createHash("sha256").update(file.data).digest("hex") !== info.sha256
    )
      throw new Error("Invalid queued attachment");
    files.push({ name: info.name, data: file.data.toString("base64") });
  }
  return execution.parse({
    runId: lease.id,
    sessionId: data.sessionId,
    text: data.text,
    files,
    target: row.target,
    resume: row.sdk_id,
  });
}
export async function dispatch(lease: Lease) {
  const rows = await db.execute(
    sql`UPDATE runs SET dispatched=true WHERE ${owned(lease)} AND NOT dispatched RETURNING id`,
  );
  return rows.length === 1;
}
export async function renew(lease: Lease) {
  const rows = await db.execute(
    sql`UPDATE runs SET lease_until=${deadline} WHERE ${owned(lease)} RETURNING id`,
  );
  return rows.length === 1;
}
export async function cancelRun(id: string) {
  await db.execute(
    sql`UPDATE runs SET status='CANCELLED',finished=${now},sequence=sequence+1 WHERE id=${id} AND status='RUNNING'`,
  );
}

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
export const markThinking = (lease: Lease, durationMs: number | null) =>
  db.execute(
    sql`UPDATE runs SET thinking=coalesce(thinking,'{}'::jsonb) || ${JSON.stringify({ durationMs })}::jsonb,sequence=sequence+1 WHERE ${owned(lease)}`,
  );
export const append = async (lease: Lease, chunk: string, field: "delta" | "thinking.delta") =>
  field === "thinking.delta"
    ? db.execute(
        sql`UPDATE runs SET thinking=jsonb_set(thinking,'{text}',to_jsonb(coalesce(thinking->>'text','') || ${chunk}::text)),sequence=sequence+1 WHERE ${owned(lease)} AND thinking IS NOT NULL RETURNING id`,
      )
    : db.execute(
        sql`UPDATE runs SET answer=answer || ${chunk}, sequence=sequence+1 WHERE ${owned(lease)} RETURNING id`,
      );
export async function finish(
  lease: Lease,
  status: "FAILED" | "INTERRUPTED",
  failure: string | null = null,
) {
  await db.execute(
    sql`UPDATE runs SET status=${status},failure=${failure},finished=${now},sequence=sequence+1 WHERE ${owned(lease)}`,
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
export async function updateSteps(lease: Lease, steps: Step[]) {
  await db.execute(
    sql`UPDATE runs SET steps=${JSON.stringify(steps)}::jsonb,sequence=sequence+1 WHERE ${owned(lease)}`,
  );
}
export const submit = (id: string, text: string, key: string, files: Upload[] = []) =>
  db.transaction(async (tx) => {
    const [parent] = await tx.execute(sql`SELECT id FROM sessions WHERE id=${id} FOR UPDATE`);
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
      return { data };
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
    return { data };
  });

export async function succeed(
  lease: Lease,
  sdkId: string | null,
  usage?: Usage,
  artifacts: Artifact[] = [],
) {
  const outputs = artifacts.map((file) =>
    prepareFile(file.name, Buffer.from(file.content), "output"),
  );
  await db.transaction(async (tx) => {
    const [completed] = await tx.execute(
      sql`UPDATE runs SET status='SUCCEEDED',files=files || ${JSON.stringify(outputs.map((output) => output.info))}::jsonb,usage=${usage ? JSON.stringify(usage) : null}::jsonb,finished=${now},sequence=sequence+1 WHERE ${owned(lease)} RETURNING "sessionId"`,
    );
    if (completed) await insertFiles(tx, lease.id, outputs);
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

// Once dispatch was authorized we cannot prove that retrying is safe.
export async function reconcile() {
  await db.execute(sql`WITH expired AS (
    SELECT id FROM runs WHERE status='RUNNING' AND dispatched AND lease_until<=clock_timestamp()
    ORDER BY lease_until LIMIT 100 FOR UPDATE SKIP LOCKED
  ) UPDATE runs r SET status='INTERRUPTED',finished=${now},sequence=sequence+1
    FROM expired WHERE r.id=expired.id`);
}
