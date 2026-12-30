import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { localPrincipal } from "../../apps/control-plane/src/identity/provider.ts";
import { maintain } from "../../scripts/workspace.ts";

const url = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!url)(
  "only prunes verified, idle and superseded workspace snapshots under a session lock",
  async () => {
    if (!url) throw new Error("Use an isolated database");
    const root = await mkdtemp(join(tmpdir(), "navi-maint-"));
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("NAVI_USERS", "");
    const db = postgres(url);
    const store = await import("../../apps/control-plane/src/storage.ts");
    try {
      const { id } = await store.createSession(localPrincipal, null);
      const snapshots = join(root, id, "snapshots");
      const attempts = join(root, id, "attempts");
      await mkdir(attempts, { recursive: true, mode: 0o700 });
      async function version(age: number) {
        const key = randomUUID();
        const dir = join(snapshots, key);
        const project = join(dir, ".claude", "projects", "test");
        const workspace = join(dir, "workspace");
        const file = join(project, `${key}.jsonl`);
        await mkdir(project, { recursive: true, mode: 0o700 });
        await mkdir(workspace, { mode: 0o700 });
        const marker = join(dir, ".navi-v1");
        await writeFile(marker, "");
        await writeFile(file, "{}");
        const date = new Date(Date.now() - age * 86400000);
        for (const path of [
          file,
          marker,
          project,
          join(dir, ".claude", "projects"),
          join(dir, ".claude"),
          workspace,
          dir,
        ])
          await utimes(path, date, date);
        return key;
      }
      const pointer = await version(120);
      const old = await version(90);
      const recent = await version(2);
      const keep = [await version(1), await version(0)];
      const apply = () => maintain(db, root, 30, true);
      expect((await apply()).deleted).toBe(0);
      await db`UPDATE sessions SET workspace_version=${pointer},harness_state=${db.json({ format: "claude-v1", ref: pointer })} WHERE id=${id}`;
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "scripts/workspace-cli.ts"],
        {
          env: { PATH: process.env.PATH, DATABASE_URL: url, NAVI_DATA_DIR: root },
        },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        mode: "dry-run",
        snapshotBytes: 10,
        sdkBytes: 10,
        eligibleBytes: 2,
        deleted: 0,
        sessions: [{ id, eligible: [old] }],
      });
      expect(await readdir(snapshots)).toHaveLength(5);
      await db.begin(async (tx) => {
        await tx`SELECT id FROM sessions WHERE id=${id} FOR UPDATE`;
        expect((await apply()).deleted).toBe(0);
      });
      const task = await store.submit(localPrincipal, id, "queued", randomUUID());
      if (!task || typeof task === "string") throw new Error("Missing run");
      expect((await apply()).sessions[0].reason).toBe("busy");
      const lease = await store.claim(task.data.id);
      if (!lease) throw new Error("Missing lease");
      expect((await apply()).deleted).toBe(0);
      await store.cancelRun(localPrincipal, lease.id);
      expect((await apply()).sessions[0].reason).toBe("busy");
      await db`UPDATE runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${lease.id}`;
      const leftover = join(attempts, "run-scratch");
      await mkdir(leftover);
      await writeFile(join(leftover, "state"), "in use");
      expect(await apply()).toMatchObject({ deleted: 0, attemptBytes: 6 });
      await rm(leftover, { recursive: true });
      const link = join(snapshots, old, "workspace", "outside");
      await symlink(root, link);
      expect(await apply()).toMatchObject({ deleted: 0, skipped: 1 });
      await rm(link);
      const date = new Date(Date.now() - 90 * 86400000);
      await utimes(join(snapshots, old, "workspace"), date, date);
      expect(await apply()).toMatchObject({ deleted: 1, deletedBytes: 2 });
      expect((await readdir(snapshots)).sort()).toEqual([pointer, recent, ...keep].sort());
      expect(
        await readFile(
          join(snapshots, pointer, ".claude", "projects", "test", `${pointer}.jsonl`),
          "utf8",
        ),
      ).toBe("{}");
      expect((await apply()).deleted).toBe(0);
      expect((await maintain(db, root, 1)).sessions[0].eligible).toEqual([recent]);
      await expect(maintain(db, root, 0, true)).rejects.toThrow("Invalid maintenance settings");
      const drafts = join(root, id, "work-checkpoints");
      await mkdir(drafts, { mode: 0o700 });
      const state = JSON.stringify({ files: [], directories: [] });
      const keys = Array.from({ length: 4 }, () => randomUUID());
      for (const [i, key] of keys.entries()) {
        const path = join(drafts, key);
        await writeFile(path, state, { mode: 0o600 });
        const time = new Date(Date.now() - (100 - i) * 86400000);
        await utimes(path, time, time);
      }
      await db`UPDATE sessions SET work_checkpoint=${keys[0]} WHERE id=${id}`;
      expect(await maintain(db, root)).toMatchObject({
        checkpointBytes: 4 * state.length,
        eligibleBytes: state.length,
        sessions: [{ eligible: [`work-checkpoints/${keys[1]}`] }],
      });
      // Historical diff references must survive retirement of the session pointers.
      await db`UPDATE runs SET work_base=${recent},work_start=${keys[1]},work_end=${keys[0]} WHERE id=${lease.id}`;
      expect(await maintain(db, root, 1)).toMatchObject({
        eligibleBytes: 0,
        sessions: [{ reason: "retained" }],
      });
      await db`UPDATE runs SET work_start=${keys[0]},work_end=${keys[1]} WHERE id=${lease.id}`;
      expect((await maintain(db, root, 1)).eligibleBytes).toBe(0);
      expect((await maintain(db, root, 1, true)).deleted).toBe(0);
      await db`UPDATE runs SET work_base=NULL,work_start=NULL,work_end=NULL WHERE id=${lease.id}`;
      const bad = join(drafts, randomUUID());
      await symlink(join(drafts, keys[0]), bad);
      expect(await apply()).toMatchObject({ deleted: 0, skipped: 1 });
      await rm(bad);
      await db`UPDATE sessions SET work_checkpoint=${randomUUID()} WHERE id=${id}`;
      expect(await apply()).toMatchObject({ deleted: 0, skipped: 1 });
      await db`UPDATE sessions SET work_checkpoint=${keys[0]},workspace_version=NULL,harness_state=NULL WHERE id=${id}`;
      expect(await apply()).toMatchObject({ deleted: 1, deletedBytes: state.length });
      expect((await readdir(drafts)).sort()).toEqual([keys[0], keys[2], keys[3]].sort());
      expect(await readFile(join(drafts, keys[0]), "utf8")).toBe(state);
      // Newest-by-time and native IDs are never authoritative.
      const versionId = randomUUID();
      await rename(join(snapshots, pointer), join(snapshots, versionId));

      await db`UPDATE sessions SET workspace_version=${versionId},harness_state=${db.json({ format: "claude-v1", ref: randomUUID() })} WHERE id=${id}`;
      expect((await apply()).sessions[0].reason).toBe("unverified");
      await db`UPDATE sessions SET harness_state=${db.json({ format: "claude-v1", ref: pointer })} WHERE id=${id}`;
      expect((await apply()).sessions[0].reason).toBe("retained");
      await rm(join(snapshots, versionId, ".claude"), { recursive: true });
      await db`UPDATE sessions SET harness_state=NULL WHERE id=${id}`;
      expect((await apply()).sessions[0].reason).toBe("retained");
      const alias = join(root, "alias");
      await symlink(root, alias);
      await expect(maintain(db, `${alias}/`, 30, true)).rejects.toThrow("Unsafe filesystem entry");
    } finally {
      await store.closeStore();
      await db.end();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  15000,
);
