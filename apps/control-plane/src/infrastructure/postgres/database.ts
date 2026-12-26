import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { migrate } from "./migrate.ts";

export const client = postgres(
  process.env.DATABASE_URL || "postgres://navi@127.0.0.1:55437/postgres",
  {
    onnotice: () => {},
  },
);
export const db = drizzle(client);
try {
  await migrate(client);
} catch (error) {
  await client.end();
  throw error;
}
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const closeStore = () => client.end();
