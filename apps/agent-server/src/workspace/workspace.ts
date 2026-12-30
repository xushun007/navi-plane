import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, opendir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Execution, WorkspaceProbeState, WorkspaceRequest } from "@navi/protocol/internal";
import { session } from "@navi/protocol/public";
import type { z } from "zod";
import { decodeState, encodeState, maxSnapshotBytes, type shellState } from "./work-file.ts";

export class WorkspaceError extends Error {
  constructor() {
    super("Unsafe session workspace");
    this.name = "WorkspaceError";
  }
}

export async function checkedEntry(path: string, device?: number) {
  const stat = await lstat(path);
  if (
    stat.isSymbolicLink() ||
    (device !== undefined && stat.dev !== device) ||
    (process.getuid && stat.uid !== process.getuid()) ||
    (stat.mode & 0o022) !== 0
  ) {
    throw new WorkspaceError();
  }
  return stat;
}

// The configured storage parent is trusted. Below it, inspect each directory
// before creating children. Never chmod a path that could dereference a symlink.
async function directory(path: string, device?: number) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const stat = await checkedEntry(path, device);
  if (!stat.isDirectory()) throw new WorkspaceError();

  if (device !== undefined && (stat.mode & 0o077) !== 0) {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await handle.chmod(0o700);
    } finally {
      await handle.close();
    }
  }
  return stat.dev;
}

export function uuid(value: string) {
  const parsed = session.shape.id.safeParse(value);
  if (!parsed.success) throw new WorkspaceError();
  return parsed.data.toLowerCase();
}

async function copyTree(source: string, destination: string, device: number, signal?: AbortSignal) {
  if (!(await checkedEntry(source, device)).isDirectory()) throw new WorkspaceError();
  await mkdir(destination, { mode: 0o700 });
  for await (const entry of await opendir(source)) {
    signal?.throwIfAborted();
    const path = join(source, entry.name);
    const target = join(destination, entry.name);
    const stat = await checkedEntry(path, device);
    if (stat.isDirectory()) await copyTree(path, target, device, signal);
    else if (stat.isFile() && stat.nlink === 1)
      await copyFile(path, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    else throw new WorkspaceError();
  }
}

export async function optionalEntry(path: string, device: number) {
  try {
    return await checkedEntry(path, device);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
}

type Input = Pick<
  Execution,
  "workspaceKey" | "transcriptVersion" | "sessionId" | "workspaceVersion" | "workCheckpoint"
>;

async function snapshotSource(snapshots: string, version: string, device: number) {
  const source = join(snapshots, version);
  if (!(await checkedEntry(source, device)).isDirectory()) throw new WorkspaceError();
  const marker = await checkedEntry(join(source, ".navi-v1"), device);
  if (!marker.isFile() || marker.nlink !== 1 || marker.size !== 0) throw new WorkspaceError();
  return source;
}

// Check accessibility without copying a snapshot, reading a large checkpoint or
// creating any directories. Execution still validates and reads the full data.
export async function probeWorkspace(
  input: { transcriptVersion?: string } & Pick<
    WorkspaceRequest,
    "sessionId" | "workspaceVersion" | "workCheckpoint"
  >,
): Promise<WorkspaceProbeState> {
  try {
    const root = resolve(process.env.NAVI_DATA_DIR || ".local/sessions");
    const base = join(root, uuid(input.sessionId));
    const storage = await checkedEntry(root);
    const device = storage.dev;
    if (!storage.isDirectory() || !(await checkedEntry(base, device)).isDirectory())
      throw new WorkspaceError();
    if (input.workspaceVersion) {
      const snapshots = join(base, "snapshots");
      if (!(await checkedEntry(snapshots, device)).isDirectory()) throw new WorkspaceError();
      const source = await snapshotSource(snapshots, uuid(input.workspaceVersion), device);
      if (input.transcriptVersion)
        await snapshotSource(snapshots, uuid(input.transcriptVersion), device);
      const cwd = join(source, "workspace");
      if (!(await checkedEntry(cwd, device)).isDirectory()) throw new WorkspaceError();
      const dir = await open(
        cwd,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      await dir.close();
    }
    if (input.workCheckpoint) {
      const drafts = join(base, "work-checkpoints");
      if (!(await checkedEntry(drafts, device)).isDirectory()) throw new WorkspaceError();
      const handle = await openCheckpoint(join(drafts, uuid(input.workCheckpoint)), device);
      await handle.close();
    }
    return "ready";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return "workspace_missing";
    return error instanceof WorkspaceError ? "workspace_invalid" : "workspace_unavailable";
  }
}

async function openCheckpoint(path: string, device: number) {
  const entry = await checkedEntry(path, device);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxSnapshotBytes)
    throw new WorkspaceError();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await handle.stat();
    if (actual.ino !== entry.ino || actual.dev !== device || actual.nlink !== 1)
      throw new WorkspaceError();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readState(path: string, device: number, signal?: AbortSignal) {
  const handle = await openCheckpoint(path, device);
  try {
    const bytes = await handle.readFile({ signal });
    const state = decodeState(bytes);
    return { bytes, state };
  } finally {
    await handle.close();
  }
}

async function saveCheckpoint(
  drafts: string,
  device: number,
  bytes: ReturnType<typeof encodeState>,
  signal?: AbortSignal,
) {
  if (Buffer.isBuffer(bytes) && bytes.length > maxSnapshotBytes) throw new WorkspaceError();
  await directory(drafts, device);
  const version = randomUUID();
  await writeFile(join(drafts, version), bytes, { flag: "wx", mode: 0o600, signal });

  return version;
}

// Read only immutable virtual state. Never fork the SDK workspace for browsing.
export async function openWorkState(input: WorkspaceRequest, { allowEmpty = false } = {}) {
  if (!allowEmpty && !input.workspaceVersion && !input.workCheckpoint) return;
  const root = resolve(process.env.NAVI_DATA_DIR || ".local/sessions");
  const base = join(root, uuid(input.sessionId));
  const drafts = join(base, "work-checkpoints");
  const snapshots = join(base, "snapshots");
  const storage = await checkedEntry(root);
  if (!storage.isDirectory()) throw new WorkspaceError();
  const device = storage.dev;
  for (const path of [base, input.workCheckpoint ? drafts : snapshots]) {
    if (!(await checkedEntry(path, device)).isDirectory()) throw new WorkspaceError();
  }
  function writable(state: z.infer<typeof shellState>) {
    return {
      state,
      save: () => saveCheckpoint(drafts, device, encodeState(state)),
    };
  }
  // The first Bash call may have created a guest before any successful snapshot.
  function empty() {
    return allowEmpty ? writable({ files: [], directories: [] }) : undefined;
  }
  let path: string;
  if (input.workCheckpoint) {
    path = join(drafts, uuid(input.workCheckpoint));
  } else {
    if (!input.workspaceVersion) return empty();
    const source = await snapshotSource(snapshots, uuid(input.workspaceVersion), device);
    const cwd = join(source, "workspace");
    if (!(await checkedEntry(cwd, device)).isDirectory()) throw new WorkspaceError();
    path = join(cwd, ".navi-shell.json");
    if (!(await optionalEntry(path, device))) return empty();
  }
  return writable((await readState(path, device)).state);
}

export async function prepareWorkspace(input: Input, signal?: AbortSignal) {
  const id = uuid(input.workspaceKey ?? input.sessionId);
  const version = input.workspaceVersion === null ? null : uuid(input.workspaceVersion);
  signal?.throwIfAborted();
  const root = resolve(process.env.NAVI_DATA_DIR || ".local/sessions");
  const base = join(root, id);
  const snapshots = join(base, "snapshots");
  const attempts = join(base, "attempts");
  await mkdir(resolve(root, ".."), { recursive: true, mode: 0o700 });
  const device = await directory(root);
  for (const path of [base, snapshots, attempts]) await directory(path, device);

  const source = version ? await snapshotSource(snapshots, version, device) : null;
  const home = await mkdtemp(join(attempts, "run-"));
  const cwd = join(home, "workspace");
  const drafts = join(base, "work-checkpoints");
  const state = join(cwd, ".navi-shell.json");
  let lastDigest: string | undefined;
  const discard = () => rm(home, { recursive: true, force: true, maxRetries: 3 });
  try {
    if (source) await copyTree(join(source, "workspace"), cwd, device, signal);
    else await mkdir(cwd, { mode: 0o700 });
    signal?.throwIfAborted();
    if (input.workCheckpoint) {
      await directory(drafts, device);
      const { bytes } = await readState(join(drafts, uuid(input.workCheckpoint)), device, signal);
      await rm(state, { force: true });
      await writeFile(state, bytes, { flag: "wx", mode: 0o600, signal });
      lastDigest = digest(bytes);
    }
    return {
      home,
      cwd,
      source: input.transcriptVersion
        ? await snapshotSource(snapshots, uuid(input.transcriptVersion), device)
        : source,
      device,
      discard,
      snapshot,
      checkpoint,
    };
  } catch (error) {
    await discard();
    throw error;
  }

  function digest(bytes: Buffer) {
    return createHash("sha256").update(bytes).digest("hex");
  }

  // Copy only the atomically committed virtual filesystem. Never promote a partial SDK fork.
  async function checkpoint() {
    signal?.throwIfAborted();
    if (!(await optionalEntry(state, device))) return;
    const { bytes } = await readState(state, device, signal);
    const hash = digest(bytes);
    if (hash === lastDigest) return;
    const version = await saveCheckpoint(drafts, device, bytes, signal);
    lastDigest = hash;
    return version;
  }

  // A separate copy also fences late writes through open file descriptors.
  // Only the control plane's fenced transaction can make this version current.
  async function snapshot(saveState?: (target: string) => Promise<void>) {
    signal?.throwIfAborted();
    const version = randomUUID();
    const target = join(snapshots, version);
    await mkdir(target, { mode: 0o700 });
    try {
      await copyTree(cwd, join(target, "workspace"), device, signal);
      await saveState?.(target);
      signal?.throwIfAborted();
      await writeFile(join(target, ".navi-v1"), "", { mode: 0o600, flag: "wx", signal });
      return version;
    } catch (error) {
      await rm(target, { recursive: true, force: true });
      throw error;
    }
  }
}
