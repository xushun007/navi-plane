import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { expect, it } from "vitest";
import { migrate } from "../../apps/control-plane/src/infrastructure/postgres/migrate.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "reports replay, sandbox and artifact usage without deleting files or exposing contents",
  async () => {
    if (!database) throw Error("Isolated database required");
    const schema = `storage_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(database);
    url.searchParams.set("search_path", schema);
    const opts = { max: 1, onnotice: () => {} };
    const admin = postgres(database, opts);
    const db = postgres(url.href, opts);
    const root = await mkdtemp(join(tmpdir(), "navi-report-"));
    const artifacts = join(root, "artifacts");
    const workspace = join(root, "workspace");
    const run = (...args: string[]) =>
      promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "scripts/storage-report.ts", ...args],
        {
          env: {
            PATH: process.env.PATH,
            DATABASE_URL: url.href,
            NAVI_DATA_DIR: workspace,
            NAVI_ARTIFACT_DIR: artifacts,
          },
        },
      );
    try {
      await admin`CREATE SCHEMA ${admin(schema)}`;
      await migrate(db);
      await mkdir(workspace);
      const idle = randomUUID(),
        busy = randomUUID(),
        unknown = randomUUID(),
        file = randomUUID(),
        orphan = randomUUID();
      const old = new Date(Date.now() - 31 * 86400000);
      for (const session of [idle, busy, unknown]) {
        await mkdir(join(artifacts, session), { recursive: true, mode: 0o700 });
        if (session === unknown) continue;
        await db`INSERT INTO sessions(id,tenant_id,owner_id,title,sandbox,sandbox_due) VALUES(${session},'private','private','private','{"state":"paused"}',now())`;
        const [r] =
          await db`INSERT INTO runs("sessionId",request_key,text,status) VALUES(${session},gen_random_uuid(),'private',${session === idle ? "SUCCEEDED" : "RUNNING"}) RETURNING id`;
        await db`INSERT INTO run_files(id,run_id,name,bytes,sha256) VALUES(${session === idle ? file : randomUUID()},${r.id},'private',7,repeat('a',64))`;
      }
      await db`INSERT INTO tasks(tenant_id,owner_id,creation_key,spec) VALUES('private','private',gen_random_uuid(),'{}')`;
      for (const [session, id] of [
        [idle, file],
        [idle, orphan],
        [busy, file],
        [busy, randomUUID()],
        [unknown, randomUUID()],
      ]) {
        const path = join(artifacts, session, id);
        await writeFile(path, "private", { mode: 0o600 });
        await utimes(path, old, old);
      }
      await writeFile(join(artifacts, idle, randomUUID()), "private", { mode: 0o600 });
      await symlink(join(artifacts, idle, file), join(artifacts, idle, randomUUID()));
      const { stdout } = await run();
      expect(stdout).not.toContain("private");
      expect(JSON.parse(stdout)).toMatchObject({
        mode: "dry-run",
        days: 30,
        events: {
          runCount: 2,
          taskCount: 1,
          runBytes: expect.any(Number),
          taskBytes: expect.any(Number),
        },
        sandboxes: { paused: 2, due: 2 },
        workspace: { mode: "dry-run", deleted: 0, eligibleBytes: 0 },
        artifacts: {
          availableBytes: expect.any(Number),
          registered: 2,
          registeredBytes: 14,
          observedBytes: 42,
          missingOrUnsafe: 1,
          sizeMismatch: 0,
          misplaced: 1,
          skipped: 1,
          unregistered: 4,
          reviewCount: 1,
          reviewBytes: 7,
          sample: [{ sessionId: idle, id: orphan, bytes: 7 }],
        },
      });
      await writeFile(join(artifacts, idle, file), "different");
      expect(JSON.parse((await run("--days", "45")).stdout).artifacts).toMatchObject({
        reviewCount: 0,
        sizeMismatch: 1,
      });
      const dbOnly = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "scripts/storage-report.ts"],
        { env: { PATH: process.env.PATH, DATABASE_URL: url.href } },
      );
      expect(JSON.parse(dbOnly.stdout)).toMatchObject({
        artifacts: null,
        workspace: null,
        events: { taskCount: 1 },
      });
      await expect(run("--days", "0")).rejects.toMatchObject({ code: 1, stdout: "" });
      await expect(run("--apply")).rejects.toMatchObject({ code: 1, stdout: "" });
      expect(await readFile(join(artifacts, idle, orphan), "utf8")).toBe("private");
      expect((await db`SELECT FROM run_files`).length).toBe(2);
    } finally {
      await db.end();
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      await admin.end();
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);
