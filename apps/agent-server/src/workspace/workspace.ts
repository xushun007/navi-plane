import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, open, opendir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Execution } from "@navi/protocol/internal";
import { session } from "@navi/protocol/public";
import { shellState } from "./work-file.ts";

export class WorkspaceError extends Error {
  constructor() {
    super("Unsafe session workspace");
    this.name = "WorkspaceError";
  }
}

async function checkedEntry(path: string, device?: number) {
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
    // Older SDK versions create .claude with 0755.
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

function uuid(value: string) {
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

async function optionalEntry(path: string, device: number) {
  try {
    return await checkedEntry(path, device);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
}

// Copy only the selected native fork. Never import configuration, credentials,
// unrelated attempts or the growing set of previous project directories.
async function copyTranscript(source: string, target: string, id: string, device: number) {
  const config = join(source, ".claude");
  const next = join(target, ".claude");
  await mkdir(next, { mode: 0o700 });
  if (!(await optionalEntry(config, device))) return false;
  const projects = join(config, "projects");
  if (!(await optionalEntry(projects, device))) return false;
  for await (const project of await opendir(projects)) {
    const dir = join(projects, project.name);
    if (!(await checkedEntry(dir, device)).isDirectory()) continue;
    const path = join(dir, `${id}.jsonl`);
    const stat = await optionalEntry(path, device);
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1) throw new WorkspaceError();
    if (!stat.size) return false;
    const dest = join(next, "projects", project.name);
    await mkdir(dest, { recursive: true, mode: 0o700 });
    await copyFile(path, join(dest, `${id}.jsonl`), constants.COPYFILE_EXCL);
    return true;
  }
  return false;
}

type Input = Pick<Execution, "sessionId" | "resume" | "versionedWorkspace" | "workCheckpoint">;

export async function prepareWorkspace(input: Input, signal?: AbortSignal) {
  const id = uuid(input.sessionId);
  const resume = input.resume === null ? null : uuid(input.resume);
  if (input.versionedWorkspace && !resume) throw new WorkspaceError();
  signal?.throwIfAborted();
  const root = resolve(process.env.NAVI_DATA_DIR || ".local/sessions");
  const base = join(root, id);
  const snapshots = join(base, "snapshots");
  const attempts = join(base, "attempts");
  await mkdir(resolve(root, ".."), { recursive: true, mode: 0o700 });
  const device = await directory(root);
  for (const path of [base, snapshots, attempts]) await directory(path, device);

  // Never fall back to legacy files if a published snapshot has gone missing.
  const source = resume && input.versionedWorkspace !== false ? join(snapshots, resume) : base;
  if (source === base) {
    await directory(join(base, "workspace"), device);
    await directory(join(base, ".claude"), device);
  } else if (!(await checkedEntry(source, device)).isDirectory()) throw new WorkspaceError();

  const home = await mkdtemp(join(attempts, "run-"));
  const cwd = join(home, "workspace");
  const config = join(home, ".claude");
  const drafts = join(base, "work-checkpoints");
  const state = join(cwd, ".navi-shell.json");
  let lastDigest: string | undefined;
  const discard = () => rm(home, { recursive: true, force: true, maxRetries: 3 });
  try {
    await copyTree(join(source, "workspace"), cwd, device, signal);
    if (resume) await copyTranscript(source, home, resume, device);
    else await mkdir(config, { mode: 0o700 });
    signal?.throwIfAborted();
    if (input.workCheckpoint) {
      await directory(drafts, device);
      const bytes = await readState(join(drafts, uuid(input.workCheckpoint)));
      await rm(state, { force: true });
      await writeFile(state, bytes, { flag: "wx", mode: 0o600, signal });
      lastDigest = digest(bytes);
    }
    return { home, cwd, config, discard, snapshot, checkpoint };
  } catch (error) {
    await discard();
    throw error;
  }

  function digest(bytes: Buffer) {
    return createHash("sha256").update(bytes).digest("hex");
  }

  async function readState(path: string) {
    const entry = await checkedEntry(path, device);
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > 4194304) throw new WorkspaceError();
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await handle.readFile({ signal });
      shellState.parse(JSON.parse(bytes.toString("utf8")));
      return bytes;
    } finally {
      await handle.close();
    }
  }

  // Copy only the atomically committed virtual filesystem. Never promote a partial SDK fork.
  async function checkpoint() {
    signal?.throwIfAborted();
    if (!(await optionalEntry(state, device))) return;
    const bytes = await readState(state);
    const hash = digest(bytes);
    if (hash === lastDigest) return;
    await directory(drafts, device);
    const version = randomUUID();
    await writeFile(join(drafts, version), bytes, { flag: "wx", mode: 0o600, signal });
    lastDigest = hash;
    return version;
  }

  // A separate copy also fences late writes through open file descriptors.
  // Only the control plane's fenced transaction can make this version current.
  async function snapshot(sdkId: string) {
    signal?.throwIfAborted();
    const version = uuid(sdkId);
    const target = join(snapshots, version);
    await mkdir(target, { mode: 0o700 });
    try {
      await copyTree(cwd, join(target, "workspace"), device, signal);
      if (!(await copyTranscript(home, target, version, device))) throw new WorkspaceError();
      signal?.throwIfAborted();
    } catch (error) {
      await rm(target, { recursive: true, force: true });
      throw error;
    }
  }
}
