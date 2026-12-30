import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { migrate } from "../../apps/control-plane/src/infrastructure/postgres/migrate.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
const baseline = new URL(
  "../../apps/control-plane/src/infrastructure/postgres/migrations/001.sql",
  import.meta.url,
);

async function isolated(
  test: (sql: postgres.Sql, other: postgres.Sql, directory: URL) => Promise<void>,
) {
  if (!database) throw Error("Use an isolated test database");
  const schema = `upgrade_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(database);
  url.searchParams.set("search_path", schema);
  const directory = pathToFileURL(`${await mkdtemp(join(tmpdir(), "navi-schema-"))}/`);
  const options = { max: 1, onnotice: () => {} };
  const admin = postgres(database, options);
  const sql = postgres(url.href, options);
  const other = postgres(url.href, options);
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`;
    for (const connection of [sql, other]) {
      const [row] = await connection`SELECT current_schema() AS name`;
      expect(row.name).toBe(schema);
    }
    await writeFile(new URL("001.sql", directory), await readFile(baseline));
    await test(sql, other, directory);
  } finally {
    await Promise.all([sql.end(), other.end()]);
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
}

describe.skipIf(!database)("versioned PostgreSQL startup", () => {
  it("serializes two fresh control planes and applies only new migrations on restart", () =>
    isolated(async (sql, other, dir) => {
      await writeFile(
        new URL("002.sql", dir),
        "CREATE TABLE once_only(id integer); INSERT INTO once_only VALUES(1);",
      );
      await Promise.all([migrate(sql, dir), migrate(other, dir)]);
      const before = await sql`SELECT * FROM navi_schema_migrations ORDER BY version`;
      expect(before.map((r) => r.version)).toEqual([1, 2]);
      await migrate(sql, dir);
      expect(await sql`SELECT * FROM navi_schema_migrations ORDER BY version`).toEqual(before);
      expect(await sql`SELECT id FROM once_only`).toEqual([{ id: 1 }]);
      await writeFile(new URL("003.sql", dir), "INSERT INTO once_only VALUES(2)");
      await migrate(other, dir);
      expect(await sql`SELECT id FROM once_only ORDER BY id`).toEqual([{ id: 1 }, { id: 2 }]);
    }));

  it("baselines untracked v1 data and preserves uncertain terminal ownership", () =>
    isolated(async (sql, other, dir) => {
      await sql.unsafe(await readFile(baseline, "utf8"));
      const [session] =
        await sql`INSERT INTO sessions(tenant_id,owner_id,title,sandbox,sandbox_until)
      VALUES ('a','b','existing','{"pending":"terminal","id":"guest","state":"running"}','infinity') RETURNING id`;
      await sql`INSERT INTO runs("sessionId",request_key,text,status) VALUES (${session.id},gen_random_uuid(),'existing turn','SUCCEEDED')`;
      await sql`ALTER TABLE sessions DROP COLUMN sandbox_writer`;
      await migrate(sql, dir);
      const query = () =>
        sql`SELECT s.title,r.text,s.sandbox_writer,s.sandbox->'pending' AS pending FROM sessions s JOIN runs r ON r."sessionId"=s.id`;
      const rows = await query();
      expect(rows).toMatchObject([
        {
          title: "existing",
          text: "existing turn",
          sandbox_writer: null,
          pending: { action: "terminal", token: expect.any(String) },
        },
      ]);
      await migrate(other, dir);
      expect(await query()).toEqual(rows);
    }));

  it("upgrades a tracked baseline and preserves preferences from untracked deployments", () =>
    isolated(async (sql, other, dir) => {
      await migrate(sql, dir);
      // Reproduce the exact pre-ledger schema, before personal skills existed.
      await writeFile(new URL("002.sql", dir), await readFile(new URL("002.sql", baseline)));
      await migrate(other, dir);
      const version = "a".repeat(64);
      await sql`INSERT INTO disabled_skills VALUES ('tenant', 'owner', ${version})`;
      const [cloud] =
        await sql`INSERT INTO sessions(tenant_id,owner_id,title,target) VALUES ('tenant','owner','existing','{"cloud":{"allowInternet":false},"sandbox":true}') RETURNING id`;
      await sql`INSERT INTO sessions(tenant_id,owner_id,title) VALUES ('tenant','owner','local')`;
      const previous = "c".repeat(64);
      await sql`UPDATE sessions SET target='{"cloud":{"allowInternet":false,"storage":"agenticfs"},"sandbox":true}',sandbox=${sql.json({ state: "released", sandboxScope: previous })}::jsonb WHERE id=${cloud.id}`;
      // The previous deployment included disabled_skills but had no migration ledger.
      await sql`DROP TABLE navi_schema_migrations`;
      await migrate(sql);
      await migrate(other);
      expect(await sql`SELECT session_id,status,storage_scope FROM workspaces`).toEqual([
        { session_id: cloud.id, status: "active", storage_scope: previous },
      ]);
      expect(await sql`SELECT * FROM disabled_skills`).toEqual([
        { tenant_id: "tenant", owner_id: "owner", version },
      ]);
      expect(
        (await sql`SELECT version FROM navi_schema_migrations ORDER BY version`).map(
          (row) => row.version,
        ),
      ).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
      ]);
    }));

  it("refuses incompatible data before recording any baseline", () =>
    isolated(async (sql, _, dir) => {
      await sql`CREATE TABLE sessions (id integer)`;
      await expect(migrate(sql, dir)).rejects.toThrow("Incompatible NaviPlane database");
      expect(
        (await sql`SELECT to_regclass('navi_schema_migrations') AS history`)[0].history,
      ).toBeNull();
    }));

  it("rejects gaps, changed applied files and older deployments before executing SQL", () =>
    isolated(async (sql, _, dir) => {
      await migrate(sql, dir);
      const second = new URL("002.sql", dir);
      await writeFile(new URL("003.sql", dir), "SELECT 1;");
      await expect(migrate(sql, dir)).rejects.toThrow("consecutive");
      await writeFile(second, "CREATE TABLE later (id integer)");
      await writeFile(new URL("001.sql", dir), "SELECT 1;");
      await expect(migrate(sql, dir)).rejects.toThrow("history mismatch");
      expect((await sql`SELECT to_regclass('later') AS name`)[0].name).toBeNull();
      await writeFile(new URL("001.sql", dir), await readFile(baseline));
      await migrate(sql, dir);
      await rm(new URL("003.sql", dir));
      await expect(migrate(sql, dir)).rejects.toThrow("history mismatch");
    }));

  it("rolls back the complete pending batch and retries after repair", () =>
    isolated(async (sql, _, dir) => {
      await migrate(sql, dir);
      await writeFile(new URL("002.sql", dir), "CREATE TABLE later (id integer)");
      await writeFile(new URL("003.sql", dir), "SELECT 1/0");
      await expect(migrate(sql, dir)).rejects.toThrow("division by zero");
      expect((await sql`SELECT to_regclass('later') AS name`)[0].name).toBeNull();
      expect(await sql`SELECT version FROM navi_schema_migrations`).toEqual([{ version: 1 }]);
      await writeFile(new URL("003.sql", dir), "INSERT INTO later VALUES(1)");
      await migrate(sql, dir);
      expect(await sql`SELECT * FROM later`).toEqual([{ id: 1 }]);
    }));
});
