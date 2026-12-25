import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { expect, it } from "vitest";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "rolls back a corrupt inline manifest and exports multiple pages before dropping data",
  async () => {
    if (!database) throw Error("Missing test database");
    const root = await mkdtemp(join(tmpdir(), "navi-inline-"));
    const schema = `migration_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(database);
    url.searchParams.set("search_path", schema);
    const admin = postgres(database, { onnotice: () => {} });
    const sql = postgres(url.href, { max: 1 });
    const session = randomUUID();
    const run = randomUUID();
    const destination = join(root, "files");
    const migrate = () =>
      promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "scripts/migrate-artifacts.ts", "--offline-copy"],
        { env: { ...process.env, DATABASE_URL: url.href, NAVI_ARTIFACT_DIR: destination } },
      );
    try {
      await admin`CREATE SCHEMA ${admin(schema)}`;
      const [current] = await sql`SELECT current_schema()`;
      expect(current.current_schema).toBe(schema);
      await sql`CREATE TABLE sessions (id uuid, CONSTRAINT session_workspace_state_v1 CHECK(id IS NOT NULL))`;
      await sql`CREATE TABLE runs (id uuid,"sessionId" uuid,files jsonb,status text)`;
      await sql`CREATE TABLE run_files (id uuid PRIMARY KEY,run_id uuid,data bytea)`;
      await sql`CREATE TABLE html_revisions (file_id uuid,sha256 text)`;
      await sql`CREATE TABLE project_revisions (files jsonb)`;
      await sql`INSERT INTO run_files SELECT gen_random_uuid(),${run},decode('00ff','hex') FROM generate_series(1,6)`;
      await sql`INSERT INTO runs VALUES (${run},${session},'[]','SUCCEEDED')`;
      await expect(migrate()).rejects.toThrow(/integrity check failed/);
      expect(await sql`SELECT data FROM run_files`).toHaveLength(6);
      await sql`UPDATE runs SET files=(SELECT jsonb_agg(jsonb_build_object('id',id,'sha256',encode(sha256(data),'hex'))) FROM run_files)`;
      await migrate();
      const rows = await sql`SELECT * FROM run_files`;
      expect(rows).toHaveLength(6);
      for (const row of rows) {
        expect(row).not.toHaveProperty("data");
        expect(row.bytes).toBe(2);
        expect(await readFile(join(destination, session, row.id))).toEqual(Buffer.from([0, 255]));
      }
    } finally {
      await sql.end();
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      await admin.end();
      await rm(root, { recursive: true, force: true });
    }
  },
  15000,
);
