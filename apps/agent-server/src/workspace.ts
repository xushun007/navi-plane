import { constants } from "node:fs";
import { lstat, mkdir, open, opendir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { session } from "@navi/protocol";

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

// SDK configuration, plugin state and transcripts also live below HOME.
// Inspect existing entries without following links or reading file contents.
async function verifyTree(home: string, device: number, signal?: AbortSignal) {
  const pending = [home];
  while (pending.length) {
    const parent = pending.pop();
    if (!parent) break;
    signal?.throwIfAborted();
    const entries = await opendir(parent);
    for await (const entry of entries) {
      signal?.throwIfAborted();
      const path = join(parent, entry.name);
      const stat = await checkedEntry(path, device);
      if (stat.isDirectory()) pending.push(path);
      else if (!stat.isFile() || stat.nlink !== 1) throw new WorkspaceError();
    }
  }
}

export async function prepareWorkspace(sessionId: string, signal?: AbortSignal) {
  const parsed = session.shape.id.safeParse(sessionId);
  if (!parsed.success) throw new WorkspaceError();
  signal?.throwIfAborted();
  const root = resolve(process.env.NAVI_DATA_DIR || ".local/sessions");
  const home = join(root, parsed.data.toLowerCase());
  const cwd = join(home, "workspace");
  const config = join(home, ".claude");
  await mkdir(resolve(root, ".."), { recursive: true, mode: 0o700 });
  const device = await directory(root);
  await directory(home, device);
  await directory(cwd, device);
  await directory(config, device);
  await verifyTree(home, device, signal);
  return { home, cwd, config };
}
