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
import { prepareClaudeWorkspace as prepareWorkspace } from "../../apps/agent-server/src/harness/claude/workspace.ts";
import {
  prepareWorkspace as prepareFiles,
  WorkspaceError,
} from "../../apps/agent-server/src/workspace/workspace.ts";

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

function legacy(sessionId: string, resume: string = randomUUID()) {
  return { sessionId, workspaceVersion: null, harnessState: { format: "claude-v1", ref: resume } };
}

it("forks private attempt directories and upgrades old workspaces without sharing files", async () => {
  const id = randomUUID();
  const previous = randomUUID();
  const base = join(root, id);
  const project = join(base, ".claude", "projects", "legacy");
  await mkdir(project, { recursive: true, mode: 0o700 });
  await mkdir(join(base, "workspace"), { mode: 0o700 });
  await writeFile(join(project, `${previous}.jsonl`), "prior");
  await writeFile(join(project, "other.jsonl"), "unpublished");
  await writeFile(join(base, "workspace", "state"), "apple");
  const one = await prepareWorkspace(legacy(id.toUpperCase(), previous));
  const two = await prepareWorkspace(legacy(id, previous));
  expect(one.home).not.toBe(two.home);
  expect(await readdir(join(one.config, "projects", "legacy"))).toEqual([`${previous}.jsonl`]);
  for (const path of [one.home, one.cwd, one.config])
    expect((await stat(path)).mode & 0o777).toBe(0o700);
  const file = join(one.cwd, "state");
  await writeFile(file, "pear");
  expect(await readFile(join(two.cwd, "state"), "utf8")).toBe("apple");
  expect(await readFile(join(base, "workspace", "state"), "utf8")).toBe("apple");
  const sdkId = randomUUID();
  await writeFile(join(one.config, "projects", "legacy", `${sdkId}.jsonl`), "published");
  const published = await one.snapshot(sdkId);
  await writeFile(file, "late");
  expect((await one.snapshot(sdkId)).workspaceVersion).not.toBe(published.workspaceVersion);
  const next = await prepareWorkspace({ sessionId: id, ...published });
  expect(await readFile(join(next.cwd, "state"), "utf8")).toBe("pear");
  expect(await readdir(join(next.config, "projects", "legacy"))).toEqual([`${sdkId}.jsonl`]);
  await expect(
    prepareWorkspace({ sessionId: id, ...published, workspaceVersion: randomUUID() }),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects malformed session IDs and cancelled requests before creating a root", async () => {
  for (const id of ["../outside", "/tmp", "", `${randomUUID()}/..`]) {
    await expect(prepareWorkspace(legacy(id))).rejects.toThrow(WorkspaceError);
  }
  await expect(prepareWorkspace(legacy(randomUUID()), AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await readdir(parent)).toEqual([]);
});

it.each([
  "root",
  "home",
  "attempts",
  "snapshots",
  "workspace",
  ".claude",
  ".claude/projects",
  "workspace/nested/file",
])("rejects links at %s without touching the target", async (name) => {
  const id = randomUUID();
  const home = join(root, id);
  const path = name === "root" ? root : name === "home" ? home : join(home, name);
  const other = join(parent, "outside");
  await mkdir(other);
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  await symlink(other, path);
  await expect(prepareWorkspace(legacy(id))).rejects.toThrow(WorkspaceError);
  expect(await readdir(other)).toEqual([]);
});

it("rejects hard-linked transcripts and writable shared directories", async () => {
  const id = randomUUID();
  const resume = randomUUID();
  const input = legacy(id, resume);
  const project = join(root, id, ".claude", "projects", "example");
  await mkdir(project, { recursive: true, mode: 0o700 });
  const file = join(parent, "other-session");
  await writeFile(file, "other");
  const transcript = join(project, `${resume}.jsonl`);
  await link(file, transcript);
  await expect(prepareWorkspace(input)).rejects.toThrow(WorkspaceError);
  await rm(transcript);
  await chmod(join(root, id, "workspace"), 0o777);
  await expect(prepareWorkspace(legacy(id))).rejects.toThrow(WorkspaceError);
  expect(await readFile(file, "utf8")).toBe("other");
});

it("rejects unsafe SDK IDs and links introduced by an attempt before publishing", async () => {
  const sessionId = randomUUID();
  await expect(prepareWorkspace(legacy(sessionId, "../escape"))).rejects.toThrow(WorkspaceError);
  expect(await readdir(parent)).toEqual([]);
  const attempt = await prepareWorkspace({ sessionId, workspaceVersion: null, harnessState: null });
  await expect(attempt.snapshot("../escape")).rejects.toThrow(WorkspaceError);
  await symlink(parent, join(attempt.cwd, "escape"));
  await expect(attempt.snapshot(randomUUID())).rejects.toThrow(WorkspaceError);
  expect(await readdir(join(root, sessionId, "snapshots"))).toEqual([]);
});

it("recovers only the selected Bash state after an unsuccessful attempt", async () => {
  const input = { sessionId: randomUUID(), workspaceVersion: null, harnessState: null };
  const attempt = await prepareWorkspace(input);
  const file = join(attempt.cwd, ".navi-shell.json");
  const saved = JSON.stringify({ files: [["/work/main.tsx", "YWJj"]], directories: [] });
  await writeFile(file, saved, { mode: 0o600 });
  const workCheckpoint = await attempt.checkpoint();
  expect(workCheckpoint).toBeTruthy();
  expect(await attempt.checkpoint()).toBeUndefined();
  await writeFile(file, JSON.stringify({ files: [], directories: [] }));
  expect(await attempt.checkpoint()).not.toBe(workCheckpoint);
  await attempt.discard();
  const recovered = await prepareWorkspace({ ...input, workCheckpoint });
  expect(await readFile(join(recovered.cwd, ".navi-shell.json"), "utf8")).toBe(saved);
  expect(await readdir(recovered.config)).toEqual([]);
  await recovered.discard();
  await expect(
    prepareWorkspace({ ...input, sessionId: randomUUID(), workCheckpoint }),
  ).rejects.toThrow();
  await expect(prepareWorkspace({ ...input, workCheckpoint: "../unsafe" })).rejects.toThrow();
});

it("restores files independently of native session support", async () => {
  const sessionId = randomUUID();
  const first = await prepareFiles({ sessionId, workspaceVersion: null });
  await writeFile(join(first.cwd, "marker"), "saved");
  const workspaceVersion = await first.snapshot();
  await first.discard();
  const next = await prepareFiles({ sessionId, workspaceVersion });
  expect(await readFile(join(next.cwd, "marker"), "utf8")).toBe("saved");
  await next.discard();
  await expect(
    prepareWorkspace({
      sessionId,
      workspaceVersion,
      harnessState: { format: "other-v1", ref: "thread:opaque" },
    }),
  ).rejects.toThrow(WorkspaceError);
});
