import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export const client = postgres(
  process.env.DATABASE_URL || "postgres://navi@127.0.0.1:55437/postgres",
  {
    onnotice: () => {},
  },
);
export const db = drizzle(client);
await client.begin(async (tx) => {
  await tx`SELECT pg_advisory_xact_lock(4311006)`;
  const schema = new URL("./migrations/001.sql", import.meta.url);
  await tx.unsafe(await readFile(schema, "utf8"));
});
export const closeStore = () => client.end();
export const now = sql`extract(epoch from clock_timestamp())*1000`;
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
