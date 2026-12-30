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
  probeWorkspace,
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

function snapshotInput(sessionId: string, ref: string = randomUUID()) {
  return { sessionId, workspaceVersion: randomUUID(), harnessState: { format: "claude-v1", ref } };
}
async function fixture(id: string, ref = randomUUID()) {
  const input = snapshotInput(id, ref);
  const base = join(root, id, "snapshots", input.workspaceVersion);
  const project = join(base, ".claude", "projects", "test");
  await mkdir(project, { recursive: true, mode: 0o700 });
  await mkdir(join(base, "workspace"), { mode: 0o700 });
  await writeFile(join(base, ".navi-v1"), "");
  return { input, base, project };
}

it("starts without importing files or native history from the session root", async () => {
  const sessionId = randomUUID();
  const dir = join(root, sessionId, "workspace");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, "unpublished"), "ignore");
  const attempt = await prepareWorkspace({ sessionId, workspaceVersion: null, harnessState: null });
  expect(await readdir(attempt.cwd)).toEqual([]);
  expect(await readdir(attempt.config)).toEqual([]);
  await attempt.discard();
});

it("rejects a snapshot without a completion marker", async () => {
  const { input, base } = await fixture(randomUUID());
  await rm(join(base, ".navi-v1"));
  await expect(prepareWorkspace(input)).rejects.toMatchObject({ code: "ENOENT" });
});

it("forks private attempts from the committed snapshot without sharing files", async () => {
  const id = randomUUID();
  const previous = randomUUID();
  const { input, base, project } = await fixture(id, previous);
  await writeFile(join(project, `${previous}.jsonl`), "prior");
  await writeFile(join(project, "other.jsonl"), "unpublished");
  await writeFile(join(base, "workspace", "state"), "apple");
  const one = await prepareWorkspace({ ...input, sessionId: id.toUpperCase() });
  const two = await prepareWorkspace(input);
  expect(one.home).not.toBe(two.home);
  expect(await readdir(join(one.config, "projects", "test"))).toEqual([`${previous}.jsonl`]);
  for (const path of [one.home, one.cwd, one.config])
    expect((await stat(path)).mode & 0o777).toBe(0o700);
  const file = join(one.cwd, "state");
  await writeFile(file, "pear");
  expect(await readFile(join(two.cwd, "state"), "utf8")).toBe("apple");
  expect(await readFile(join(base, "workspace", "state"), "utf8")).toBe("apple");
  const sdkId = randomUUID();
  await writeFile(join(one.config, "projects", "test", `${sdkId}.jsonl`), "published");
  const published = await one.snapshot(sdkId);
  await writeFile(file, "late");
  expect((await one.snapshot(sdkId)).workspaceVersion).not.toBe(published.workspaceVersion);
  const next = await prepareWorkspace({ sessionId: id, ...published });
  expect(await readFile(join(next.cwd, "state"), "utf8")).toBe("pear");
  expect(await readdir(join(next.config, "projects", "test"))).toEqual([`${sdkId}.jsonl`]);
  await expect(
    prepareWorkspace({ sessionId: id, ...published, workspaceVersion: randomUUID() }),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects malformed session IDs and cancelled requests before creating a root", async () => {
  for (const id of ["../outside", "/tmp", "", `${randomUUID()}/..`]) {
    await expect(prepareWorkspace(snapshotInput(id))).rejects.toThrow(WorkspaceError);
  }
  await expect(
    prepareWorkspace(snapshotInput(randomUUID()), AbortSignal.abort()),
  ).rejects.toMatchObject({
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
  const input = snapshotInput(id);
  const home = join(root, id);
  const base = join(home, "snapshots", input.workspaceVersion);
  const path =
    name === "root"
      ? root
      : name === "home"
        ? home
        : join(["attempts", "snapshots"].includes(name) ? home : base, name);
  if (path.startsWith(`${base}/`)) {
    await mkdir(base, { recursive: true, mode: 0o700 });
    await writeFile(join(base, ".navi-v1"), "");
    if (name.startsWith(".claude")) await mkdir(join(base, "workspace"), { mode: 0o700 });
  }
  const other = join(parent, "outside");
  await mkdir(other);
  await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
  await symlink(other, path);
  await expect(prepareWorkspace(input)).rejects.toThrow(WorkspaceError);
  expect(await readdir(other)).toEqual([]);
});

it("rejects hard-linked transcripts and writable shared directories", async () => {
  const id = randomUUID();
  const resume = randomUUID();
  const { input, base, project } = await fixture(id, resume);
  const file = join(parent, "other-session");
  await writeFile(file, "other");
  const transcript = join(project, `${resume}.jsonl`);
  await link(file, transcript);
  await expect(prepareWorkspace(input)).rejects.toThrow(WorkspaceError);
  await rm(transcript);
  await chmod(join(base, "workspace"), 0o777);
  await expect(prepareWorkspace(input)).rejects.toThrow(WorkspaceError);
  expect(await readFile(file, "utf8")).toBe("other");
});

it("rejects unsafe SDK IDs and links introduced by an attempt before publishing", async () => {
  const sessionId = randomUUID();
  await expect(prepareWorkspace(snapshotInput(sessionId, "../escape"))).rejects.toThrow(
    WorkspaceError,
  );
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

it("probes both committed references without allocating an attempt or following links", async () => {
  const sessionId = randomUUID();
  const workCheckpoint = randomUUID();
  const ref = { sessionId, workCheckpoint, workspaceVersion: null };
  expect(await probeWorkspace(ref)).toBe("workspace_missing");
  await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  const { input, base } = await fixture(sessionId);
  const both = { ...ref, workspaceVersion: input.workspaceVersion };
  expect(await probeWorkspace({ ...both, workCheckpoint: null })).toBe("ready");
  expect(await probeWorkspace(both)).toBe("workspace_missing");
  const drafts = join(root, sessionId, "work-checkpoints");
  await mkdir(drafts, { mode: 0o700 });
  const checkpoint = join(drafts, workCheckpoint);
  await writeFile(checkpoint, '{"files":[],"directories":[]}');
  expect(await probeWorkspace(both)).toBe("ready");
  expect(await probeWorkspace(ref)).toBe("ready");
  expect(await probeWorkspace({ ...both, workspaceVersion: randomUUID() })).toBe(
    "workspace_missing",
  );
  await rm(checkpoint);
  await symlink(join(base, ".navi-v1"), checkpoint);
  expect(await probeWorkspace(both)).toBe("workspace_invalid");
  expect(await readdir(join(root, sessionId))).not.toContain("attempts");
});

it("shares working files while keeping the original conversation's native transcript private", async () => {
  const workspaceKey = randomUUID();
  const { input, base, project } = await fixture(workspaceKey);
  const transcript = `${input.harnessState.ref}.jsonl`;
  await writeFile(join(project, transcript), "private");
  await writeFile(join(base, "workspace", "shared.txt"), "a");
  const fresh = await prepareWorkspace({
    sessionId: randomUUID(),
    workspaceKey,
    workspaceVersion: input.workspaceVersion,
    harnessState: null,
  });
  expect(await readdir(fresh.config)).toEqual([]);
  expect(await readFile(join(fresh.cwd, "shared.txt"), "utf8")).toBe("a");
  await writeFile(join(fresh.cwd, "shared.txt"), "b");
  const updated = await fresh.snapshot(randomUUID(), false);
  await fresh.discard();
  const back = await prepareWorkspace({
    ...input,
    transcriptVersion: input.workspaceVersion,
    workspaceVersion: updated.workspaceVersion,
  });
  expect(await readFile(join(back.cwd, "shared.txt"), "utf8")).toBe("b");
  expect(await readFile(join(back.config, "projects", "test", transcript), "utf8")).toBe("private");
  await back.discard();
});
