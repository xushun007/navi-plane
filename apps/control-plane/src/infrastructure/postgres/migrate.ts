import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type postgres from "postgres";

const migrations = new URL("./migrations/", import.meta.url);

async function loadMigrations(directory: URL) {
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  if (!files.length) throw new Error("Missing SQL migration baseline");
  return Promise.all(
    files.map(async (name, index) => {
      const version = index + 1;
      if (name !== `${String(version).padStart(3, "0")}.sql`)
        throw new Error(`Expected consecutive SQL migrations, found ${name}`);
      const source = await readFile(new URL(name, directory), "utf8");
      if (!source.trim()) throw new Error(`Empty migration ${name}`);
      return { version, source, checksum: createHash("sha256").update(source).digest("hex") };
    }),
  );
}

// 001.sql is the last idempotent Workspace v1 baseline. Run it once on
// untracked databases so its compatibility checks and upgrades still apply.
export async function migrate(client: postgres.Sql, directory = migrations) {
  const scripts = await loadMigrations(directory);
  await client.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4311006)`;
    await tx`CREATE TABLE IF NOT EXISTS navi_schema_migrations (
      version integer PRIMARY KEY CHECK (version > 0),
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`;
    const applied = await tx<{ version: number; checksum: string }[]>`
      SELECT version,checksum FROM navi_schema_migrations ORDER BY version`;
    for (const [index, row] of applied.entries()) {
      const script = scripts[index];
      if (!script || script.version !== row.version || script.checksum !== row.checksum)
        throw new Error(
          `Migration history mismatch at version ${row.version}. Check deployment and backups.`,
        );
    }
    for (const script of scripts.slice(applied.length)) {
      await tx.unsafe(script.source);
      await tx`INSERT INTO navi_schema_migrations(version, checksum)
        VALUES (${script.version}, ${script.checksum})`;
    }
  });
}
