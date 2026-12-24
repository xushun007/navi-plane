import { randomUUID } from "node:crypto";
import { lstat, readdir, rename, rm, statfs } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type postgres from "postgres";
import { session } from "../packages/protocol/src/index.ts";

const uuid = (value: string) =>
  value === value.toLowerCase() && session.shape.id.safeParse(value).success;

async function check(path: string, device?: number) {
  const stat = await lstat(path);
  if (
    (device !== undefined && stat.dev !== device) ||
    (process.getuid && process.getuid() !== stat.uid) ||
    (stat.mode & 0o022) !== 0 ||
    !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))
  ) {
    throw new Error("Unsafe filesystem entry");
  }
  return stat;
}

async function directory(path: string, device?: number) {
  const stat = await check(path, device);
  if (!stat.isDirectory()) throw new Error("Expected directory");
  return stat;
}

async function measure(path: string, device: number) {
  const pending = [path];
  let bytes = 0;
  let newest = 0;
  while (pending.length) {
    const entry = pending.pop();
    if (!entry) break;
    const stat = await check(entry, device);
    newest = Math.max(newest, stat.mtimeMs);
    if (stat.isFile()) bytes += stat.size;
    else for (const name of await readdir(entry)) pending.push(join(entry, name));
  }
  return { bytes, newest };
}

// Only recognize complete versions emitted by the snapshot writer. Do not prune
// partial uploads, scratch directories, foreign layouts or arbitrary UUID trees.
async function inspect(path: string, version: string, device: number) {
  const { ino } = await directory(path, device);
  const usage = await measure(path, device);
  const entries = await readdir(path);
  if (entries.length !== 2 || !entries.includes("workspace") || !entries.includes(".claude"))
    throw new Error("Unknown snapshot layout");
  await directory(join(path, "workspace"), device);
  let parent = join(path, ".claude");
  for (const name of ["projects", null, `${version}.jsonl`]) {
    const names = await readdir(parent);
    if (names.length !== 1 || (name && names[0] !== name)) throw new Error("Unknown SDK layout");
    parent = join(parent, names[0]);
  }
  const file = await check(parent, device);
  if (!file.isFile() || !file.size) throw new Error("Missing transcript");
  return { version, ino, ...usage };
}

async function scan(base: string, device: number) {
  await directory(base, device);
  const snapshots = join(base, "snapshots");
  const stamp = await directory(snapshots, device);
  const versions = [];
  for (const version of await readdir(snapshots)) {
    if (!uuid(version)) throw new Error("Unknown version");
    versions.push(await inspect(join(snapshots, version), version, device));
  }
  const attempts = join(base, "attempts");
  await directory(attempts, device);
  const scratch = await measure(attempts, device);
  return { versions, snapshots, attempts, scratch, stamp };
}

type Inventory = Awaited<ReturnType<typeof scan>>;

async function plan(
  db: postgres.Sql,
  id: string,
  inventory: Inventory,
  days: number,
  apply: boolean,
) {
  const { versions, snapshots, attempts } = inventory;
  return db.begin("isolation level read committed", async (tx) => {
    // Submission and publication both lock this row. Read active Runs in a
    // separate statement after the lock, using a fresh READ COMMITTED snapshot.
    const [row] = await tx`SELECT sdk_id FROM sessions WHERE id=${id} AND versioned_workspace
      ${apply ? tx`FOR UPDATE SKIP LOCKED` : tx``}`;
    if (!row || !versions.some((v) => v.version === row.sdk_id))
      return { reason: "unverified", items: [] };
    const [state] = await tx`SELECT EXISTS(SELECT 1 FROM runs WHERE "sessionId"=${id}
      AND (status='RUNNING' OR lease_until>clock_timestamp())) AS busy,
      extract(epoch FROM clock_timestamp())*1000 AS now`;
    if (state.busy || (await readdir(attempts)).length) return { reason: "busy", items: [] };
    // Another maintenance invocation may have finished while we were scanning.
    const current = await directory(snapshots, inventory.stamp.dev);
    if (current.ino !== inventory.stamp.ino || current.mtimeMs !== inventory.stamp.mtimeMs)
      return { reason: "changed", items: [] };
    const cutoff = Number(state.now) - days * 86400000;
    const candidates = versions
      .filter((v) => v.version !== row.sdk_id)
      .sort((a, b) => b.newest - a.newest)
      .slice(2)
      .filter((v) => v.newest < cutoff);
    const items = [];
    for (const v of candidates) {
      const path = join(snapshots, v.version);
      const trash = join(snapshots, `.prune-${randomUUID()}`);
      if (apply) {
        if ((await lstat(path)).ino !== v.ino) throw new Error("Version changed");
        await rename(path, trash);
      }
      items.push({ ...v, trash });
    }
    return { reason: candidates.length ? "eligible" : "retained", items };
  });
}

export async function maintain(db: postgres.Sql, path: string, days = 30, apply = false) {
  if (!isAbsolute(path) || !Number.isSafeInteger(days) || days < 1 || days > 36500)
    throw new Error("Invalid maintenance settings");
  const root = resolve(path);
  const { dev } = await directory(root);
  const volume = await statfs(root);
  const sessions: { id: string; reason: string; versions: number; eligible: string[] }[] = [];
  const report = {
    mode: apply ? "apply" : "dry-run",
    days,
    volumeBytes: volume.blocks * volume.bsize,
    availableBytes: volume.bavail * volume.bsize,
    snapshotBytes: 0,
    attemptBytes: 0,
    eligibleBytes: 0,
    deletedBytes: 0,
    deleted: 0,
    skipped: 0,
    sessions,
  };
  for (const id of await readdir(root)) {
    if (!uuid(id)) {
      report.skipped++;
      continue;
    }
    let inventory: Inventory;
    try {
      inventory = await scan(join(root, id), dev);
    } catch {
      report.skipped++;
      report.sessions.push({ id, reason: "unsafe-or-incomplete", versions: 0, eligible: [] });
      continue;
    }
    report.snapshotBytes += inventory.versions.reduce((n, v) => n + v.bytes, 0);
    report.attemptBytes += inventory.scratch.bytes;
    const { reason, items } = await plan(db, id, inventory, days, apply);
    if (reason !== "eligible" && reason !== "retained") report.skipped++;
    report.sessions.push({
      id,
      reason,
      versions: inventory.versions.length,
      eligible: items.map((v) => v.version),
    });
    for (const item of items) {
      report.eligibleBytes += item.bytes;
      if (!apply) continue;
      // After commit, delete only an isolated tree that still matches the scan.
      const current = await inspect(item.trash, item.version, dev);
      if (
        current.ino !== item.ino ||
        current.newest !== item.newest ||
        current.bytes !== item.bytes
      )
        throw new Error("Quarantined version changed");
      await rm(item.trash, { recursive: true });
      report.deleted++;
      report.deletedBytes += item.bytes;
    }
  }
  return report;
}
