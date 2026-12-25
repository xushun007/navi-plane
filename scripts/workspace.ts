import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, statfs } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type postgres from "postgres";
import { shellState } from "../apps/agent-server/src/workspace/work-file.ts";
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
  const modern = entries.includes(".navi-v1");
  if (modern) {
    const marker = await check(join(path, ".navi-v1"), device);
    if (!marker.isFile() || marker.size) throw new Error("Invalid snapshot marker");
  }
  await directory(join(path, "workspace"), device);
  if (modern && entries.length === 2) return { version, ino, ...usage, transcript: null, modern };
  if (entries.length !== (modern ? 3 : 2) || !entries.includes(".claude"))
    throw new Error("Unknown snapshot layout");
  let parent = join(path, ".claude");
  for (const name of ["projects", null]) {
    const names = await readdir(parent);
    if (names.length !== 1 || (name && names[0] !== name)) throw new Error("Unknown SDK layout");
    parent = join(parent, names[0]);
  }
  const files = await readdir(parent);
  const transcript = files[0]?.slice(0, -6);
  if (
    files.length !== 1 ||
    !files[0].endsWith(".jsonl") ||
    !uuid(transcript) ||
    (!modern && transcript !== version)
  )
    throw new Error("Unknown transcript");
  const file = await check(join(parent, files[0]), device);
  if (!file.isFile() || !file.size) throw new Error("Missing transcript");
  return { version, ino, ...usage, transcript, modern };
}

async function inspectDraft(path: string, version: string, device: number) {
  const stat = await check(path, device);
  if (!stat.isFile() || stat.size > 4194304) throw new Error("Unsafe checkpoint");
  shellState.strict().parse(JSON.parse(await readFile(path, "utf8")));
  return { version, ino: stat.ino, bytes: stat.size, newest: stat.mtimeMs };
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
  const drafts = join(base, "work-checkpoints");
  const draftVersions = [];
  let draftStamp: typeof stamp | undefined;
  try {
    draftStamp = await directory(drafts, device);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  if (draftStamp)
    for (const version of await readdir(drafts)) {
      if (!uuid(version)) throw new Error("Unknown checkpoint");
      draftVersions.push(await inspectDraft(join(drafts, version), version, device));
    }
  const attempts = join(base, "attempts");
  await directory(attempts, device);
  const scratch = await measure(attempts, device);
  return { versions, snapshots, attempts, scratch, stamp, drafts, draftStamp, draftVersions };
}

type Inventory = Awaited<ReturnType<typeof scan>>;

async function plan(
  db: postgres.Sql,
  id: string,
  inventory: Inventory,
  days: number,
  apply: boolean,
) {
  const { versions, snapshots, attempts, drafts, draftStamp, draftVersions } = inventory;
  return db.begin("isolation level read committed", async (tx) => {
    // Submission and publication both lock this row. Read active Runs in a
    // separate statement after the lock, using a fresh READ COMMITTED snapshot.
    const [row] =
      await tx`SELECT sdk_id,workspace_version,harness_state,work_checkpoint,versioned_workspace FROM sessions WHERE id=${id}
      ${apply ? tx`FOR UPDATE SKIP LOCKED` : tx``}`;
    const pointer = row?.workspace_version ?? (row?.versioned_workspace ? row.sdk_id : null);
    const currentVersion = versions.find((v) => v.version === pointer);
    const transcript = row?.workspace_version
      ? row.harness_state?.format === "claude-v1"
        ? row.harness_state.ref
        : null
      : row?.sdk_id;
    const verified =
      currentVersion &&
      currentVersion.modern === Boolean(row?.workspace_version) &&
      currentVersion.transcript === transcript;
    const hasDraft =
      row?.work_checkpoint && draftVersions.some((v) => v.version === row.work_checkpoint);
    if (
      !row ||
      (!verified && !hasDraft) ||
      ((row.workspace_version || row.versioned_workspace) && !verified) ||
      (row.work_checkpoint && !hasDraft)
    )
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
    if (draftStamp) {
      const now = await directory(drafts, draftStamp.dev);
      if (now.ino !== draftStamp.ino || now.mtimeMs !== draftStamp.mtimeMs)
        return { reason: "changed", items: [] };
    }
    const select = (
      all: typeof draftVersions,
      pointer: string | null,
      kind: "checkpoint" | "snapshot",
    ) =>
      all
        .filter((v) => v.version !== pointer)
        .sort((a, b) => b.newest - a.newest)
        .slice(2)
        .filter((v) => v.newest < cutoff)
        .map((v) => ({ ...v, kind }));
    const candidates = [
      ...(verified ? select(versions, pointer, "snapshot") : []),
      ...select(draftVersions, row.work_checkpoint, "checkpoint"),
    ];
    const items = [];
    for (const v of candidates) {
      const parent = v.kind === "checkpoint" ? drafts : snapshots;
      const path = join(parent, v.version);
      const trash = join(parent, `.prune-${randomUUID()}`);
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
    checkpointBytes: 0,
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
    report.checkpointBytes += inventory.draftVersions.reduce((n, v) => n + v.bytes, 0);
    report.snapshotBytes += inventory.versions.reduce((n, v) => n + v.bytes, 0);
    report.attemptBytes += inventory.scratch.bytes;
    const { reason, items } = await plan(db, id, inventory, days, apply);
    if (reason !== "eligible" && reason !== "retained") report.skipped++;
    report.sessions.push({
      id,
      reason,
      versions: inventory.versions.length,
      eligible: items.map((v) =>
        v.kind === "checkpoint" ? `work-checkpoints/${v.version}` : v.version,
      ),
    });
    for (const item of items) {
      report.eligibleBytes += item.bytes;
      if (!apply) continue;
      // After commit, delete only an isolated tree that still matches the scan.
      const current = await (item.kind === "checkpoint" ? inspectDraft : inspect)(
        item.trash,
        item.version,
        dev,
      );
      if (
        current.ino !== item.ino ||
        current.newest !== item.newest ||
        current.bytes !== item.bytes
      )
        throw new Error("Quarantined version changed");
      await rm(item.trash, { recursive: item.kind === "snapshot" });
      report.deleted++;
      report.deletedBytes += item.bytes;
    }
  }
  return report;
}
