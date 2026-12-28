import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bashSession } from "../../apps/agent-server/src/tools/bash/bash.ts";
import { prepareWorkspace } from "../../apps/agent-server/src/workspace/workspace.ts";

const token = randomUUID();
let root: string;
let agent: ChildProcess;
let url: string;

function post(body: unknown, key: string = token) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "navi-workspace-io-"));
  vi.stubEnv("NAVI_DATA_DIR", root);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const address = reservation.address();
  if (!address || typeof address === "string") throw Error("Missing local port");
  reservation.close();
  url = `http://127.0.0.1:${address.port}/workspace`;
  agent = spawn(process.execPath, ["--import", "tsx", "apps/agent-server/src/index.ts"], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      NAVI_DATA_DIR: root,
      AGENT_PORT: String(address.port),
      AGENT_TOKEN: token,
      LOG_LEVEL: "silent",
    },
    stdio: "inherit",
  });
  await vi.waitFor(async () => expect((await post({}, "bad")).status).toBe(403), {
    timeout: 10000,
  });
}, 15000);
afterAll(async () => {
  if (agent?.exitCode === null && agent.kill()) await once(agent, "exit");
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("reads only virtual bytes, rejects manual edits, and restores the snapshot on the next Bash run", async () => {
  const ref = { sessionId: randomUUID(), workspaceVersion: null };
  const list = { ...ref, workCheckpoint: null, action: "list" };
  expect(await (await post(list)).json()).toEqual({ action: "list", entries: [] });
  const run = await prepareWorkspace(ref);
  const signal = new AbortController().signal;
  const bash = bashSession(run.cwd, [], signal);
  await writeFile(join(run.cwd, "private"), "hidden");
  expect(
    (await bash("mkdir data; echo original >data/result; echo AP8= | base64 -d >image")).exitCode,
  ).toBe(0);
  const workspaceVersion = await run.snapshot();
  await run.discard();
  const snapshot = { ...list, workspaceVersion };
  const entries = await (await post(snapshot)).json();
  expect(entries.entries).toEqual(
    expect.arrayContaining([
      { path: "data", kind: "directory", bytes: 0, text: false },
      { path: "image", kind: "file", bytes: 2, text: false },
      { path: "data/result", kind: "file", bytes: 9, text: true },
    ]),
  );
  const read = { ...snapshot, action: "read", path: "data/result" };
  expect((await post({ ...read, path: "private" })).status).toBe(404);
  for (const path of ["../private", "/work/data/result", "data//result", "data\\result"]) {
    expect((await post({ ...read, path })).status).toBe(400);
  }
  const edit = { ...read, action: "edit", content: "你好" };
  expect((await post(edit)).status).toBe(403);
  expect(await (await post(read)).json()).toEqual({
    action: "read",
    data: Buffer.from("original\n").toString("base64"),
  });
  expect(await (await post({ ...read, path: "image" })).json()).toEqual({
    action: "read",
    data: "AP8=",
  });
  expect((await post({ ...read, workCheckpoint: randomUUID() })).status).toBe(503);
  const next = await prepareWorkspace({ ...ref, workspaceVersion });
  expect((await bashSession(next.cwd, [], signal)("cat data/result")).stdout).toBe("original\n");
  await next.discard();
}, 15000);

it("refuses linked or ambiguous state without exposing host paths", async () => {
  const ref = { sessionId: randomUUID(), workspaceVersion: null };
  const run = await prepareWorkspace(ref);
  const file = join(run.cwd, ".navi-shell.json");
  await writeFile(
    file,
    JSON.stringify({
      files: [
        ["/work/a", ""],
        ["/work/a", ""],
      ],
      directories: [],
    }),
  );
  const workspaceVersion = await run.snapshot();
  const target = join(
    root,
    ref.sessionId,
    "snapshots",
    workspaceVersion,
    "workspace",
    ".navi-shell.json",
  );
  const list = { ...ref, workspaceVersion, workCheckpoint: null, action: "list" };
  expect((await post(list)).status).toBe(503);
  await writeFile(file, JSON.stringify({ files: [], directories: [] }));
  for (const create of [symlink, link]) {
    await rm(target);
    await create(file, target);
    const rejected = await post(list);
    expect(rejected.status).toBe(503);
    expect(await rejected.text()).toBe("");
  }
  await run.discard();
});

it("checkpoints, restores and browses a local workspace across a Bash process restart", async () => {
  const ref = { sessionId: randomUUID(), workspaceVersion: null };
  const run = await prepareWorkspace(ref);
  const data = Buffer.alloc(2 * 1024 * 1024, 97).toString("base64");
  const files = Array.from({ length: 8 }, (_, i) => [`/work/file${i}`, data]);
  const directories = Array.from({ length: 2040 }, (_, i) => `/work/目录${i}`);
  await writeFile(join(run.cwd, ".navi-shell.json"), JSON.stringify({ files, directories }));
  const workCheckpoint = await run.checkpoint();
  await run.discard();
  const restore = await post({ ...ref, workCheckpoint, action: "restore" });
  expect(restore.status).toBe(200);
  const saved = { ...ref, workCheckpoint: (await restore.json()).checkpoint };
  const list = await post({ ...saved, action: "list" });
  expect((await list.json()).entries).toHaveLength(2048);
  const compare = await post({
    ...ref,
    workCheckpoint: null,
    action: "compare",
    end: saved.workCheckpoint,
  });
  expect((await compare.json()).result).toHaveLength(2048);
  const read = await post({ ...saved, action: "read", path: "file7" });
  expect((await read.json()).data === data).toBe(true);
  const next = await prepareWorkspace(saved);
  const bash = bashSession(next.cwd, [], new AbortController().signal);
  expect((await bash("mv file7 renamed")).exitCode).toBe(0);
  expect(await next.checkpoint()).toBeTruthy();
  await next.discard();
}, 15000);

it.runIf(process.env.NAVI_LARGE_WORKSPACE_TEST === "1")(
  "publishes and restores 500 MiB without building a single JSON string",
  async () => {
    const { encodeState } = await import("../../apps/agent-server/src/workspace/work-file.ts");
    const ref = { sessionId: randomUUID(), workspaceVersion: null };
    const run = await prepareWorkspace(ref);
    const data = Buffer.alloc(2 * 1024 * 1024, 97).toString("base64");
    const files: Array<[string, string]> = Array.from({ length: 250 }, (_, i) => [
      `/work/file${i}`,
      data,
    ]);
    await writeFile(join(run.cwd, ".navi-shell.json"), encodeState({ files, directories: [] }), {
      mode: 0o600,
    });
    const workCheckpoint = await run.checkpoint();
    await run.discard();
    const restored = await post({ ...ref, workCheckpoint, action: "restore" });
    expect(restored.status).toBe(200);
    const saved = { ...ref, workCheckpoint: (await restored.json()).checkpoint };
    const list = await post({ ...saved, action: "list" });
    expect((await list.json()).entries).toHaveLength(250);
    const last = await post({ ...saved, action: "read", path: "file249" });
    expect((await last.json()).data === data).toBe(true);
  },
  120000,
);
