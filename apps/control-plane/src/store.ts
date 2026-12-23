import { readFile } from "node:fs/promises";
import { run, session } from "@navi/protocol";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const client = postgres(process.env.DATABASE_URL || "postgres://navi@127.0.0.1:55437/postgres");
const db = drizzle(client);
await client.unsafe(await readFile(new URL("./001.sql", import.meta.url), "utf8"));
const now = sql`extract(epoch from clock_timestamp())*1000`;
// Only a single control process is supported in the demo.
await db.execute(
  sql`UPDATE runs SET status='FAILED', finished=${now}, sequence=sequence+1 WHERE status='RUNNING'`,
);

export const listSessions = async () =>
  session.array().parse(await db.execute(sql`SELECT id,title FROM sessions ORDER BY updated DESC`));
export const createSession = async () =>
  session.parse(
    (await db.execute(sql`INSERT INTO sessions(title) VALUES ('新会话') RETURNING *`))[0],
  );
export const history = async (id: string) =>
  run
    .array()
    .parse(await db.execute(sql`SELECT * FROM runs WHERE "sessionId"=${id} ORDER BY started`));
export const getRun = async (id: string) => {
  const [row] = await db.execute(sql`SELECT * FROM runs WHERE id=${id}`);
  return row ? run.parse(row) : undefined;
};
export const append = async (id: string, chunk: string) =>
  db.execute(
    sql`UPDATE runs SET answer=answer || ${chunk}, sequence=sequence+1 WHERE id=${id} AND status='RUNNING' RETURNING id`,
  );
export async function finish(id: string, status: "SUCCEEDED" | "FAILED" | "CANCELLED") {
  await db.execute(
    sql`UPDATE runs SET status=${status},finished=${now},sequence=sequence+1 WHERE id=${id} AND status='RUNNING'`,
  );
}

export const submit = (id: string, text: string, key: string) =>
  db.transaction(async (tx) => {
    const [parent] = await tx.execute(sql`SELECT id FROM sessions WHERE id=${id} FOR UPDATE`);
    if (!parent) return null;
    const [existing] = await tx.execute(
      sql`SELECT * FROM runs WHERE "sessionId"=${id} AND request_key=${key}`,
    );
    if (existing) return { data: run.parse(existing), fresh: false };
    const [created] = await tx.execute(
      sql`INSERT INTO runs("sessionId",request_key,text) VALUES (${id},${key},${text}) ON CONFLICT DO NOTHING RETURNING *`,
    );
    if (!created) return false;
    await tx.execute(
      sql`UPDATE sessions SET updated=now(), title=CASE WHEN title='新会话' THEN left(${text},32) ELSE title END WHERE id=${id}`,
    );
    return { data: run.parse(created), fresh: true };
  });
