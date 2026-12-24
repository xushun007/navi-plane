import { randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareWorkspace, WorkspaceError } from "../../apps/agent-server/src/workspace.ts";

let parent: string;
let root: string;
beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), "navi-workspace-"));
  root = join(parent, "sessions");
  vi.stubEnv("NAVI_DATA_DIR", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
});

it("keeps per-session paths stable, private and distinct on shared storage", async () => {
  const id = randomUUID();
  const [one, two] = await Promise.all([prepareWorkspace(id), prepareWorkspace(randomUUID())]);
  expect(one).toEqual({
    home: join(root, id),
    cwd: join(root, id, "workspace"),
    config: join(root, id, ".claude"),
  });
  await writeFile(join(one.cwd, "state"), "apple");
  await chmod(one.config, 0o755);
  expect(await prepareWorkspace(id.toUpperCase())).toEqual(one);
  expect(await readFile(join(one.cwd, "state"), "utf8")).toBe("apple");
  expect(await readdir(two.cwd)).toEqual([]);
  for (const path of Object.values(one)) expect((await stat(path)).mode & 0o777).toBe(0o700);
});

it("rejects malformed session IDs and cancelled requests before creating a root", async () => {
  for (const id of ["../outside", "/tmp", "", `${randomUUID()}/..`]) {
    await expect(prepareWorkspace(id)).rejects.toThrow(WorkspaceError);
  }
  await expect(prepareWorkspace(randomUUID(), AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await readdir(parent)).toEqual([]);
});

it.each(["root", "home", "workspace", ".claude", ".claude/projects", "workspace/nested/file"])(
  "rejects links at %s without touching the target",
  async (name) => {
    const id = randomUUID();
    const home = join(root, id);
    const path = name === "root" ? root : name === "home" ? home : join(home, name);
    const other = join(parent, "outside");
    await mkdir(other);
    await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
    await symlink(other, path);
    await expect(prepareWorkspace(id)).rejects.toThrow(WorkspaceError);
    expect(await readdir(other)).toEqual([]);
  },
);

it("rejects hard-linked transcripts and writable shared directories", async () => {
  const id = randomUUID();
  const one = await prepareWorkspace(id);
  const file = join(parent, "other-session");
  await writeFile(file, "other");
  const transcript = join(one.config, "session.jsonl");
  await link(file, transcript);
  await expect(prepareWorkspace(id)).rejects.toThrow(WorkspaceError);
  await rm(transcript);
  await chmod(one.cwd, 0o777);
  await expect(prepareWorkspace(id)).rejects.toThrow(WorkspaceError);
  expect(await readFile(file, "utf8")).toBe("other");
});
