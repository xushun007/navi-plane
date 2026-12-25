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
import { workspaceReply } from "../../packages/protocol/src/internal.ts";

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

it("reads only virtual bytes, edits by fork, and restores edits on the next Bash run", async () => {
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
  expect((await post({ ...edit, path: "image" })).status).toBe(400);
  expect((await post({ ...edit, content: "a".repeat(2097151) })).status).toBe(413);
  const result = workspaceReply.parse(await (await post(edit)).json());
  if (result.action !== "edit") throw Error("Missing checkpoint");
  expect(result.entries.find((file) => file.path === read.path)?.bytes).toBe(6);
  const workCheckpoint = result.checkpoint;
  expect(await (await post({ ...read, workCheckpoint })).json()).toEqual({
    action: "read",
    data: Buffer.from(edit.content).toString("base64"),
  });
  expect(await (await post(read)).json()).toEqual({
    action: "read",
    data: Buffer.from("original\n").toString("base64"),
  });
  expect(await (await post({ ...read, workCheckpoint, path: "image" })).json()).toEqual({
    action: "read",
    data: "AP8=",
  });
  expect((await post({ ...read, workCheckpoint: randomUUID() })).status).toBe(503);
  const next = await prepareWorkspace({ ...ref, workspaceVersion, workCheckpoint });
  expect((await bashSession(next.cwd, [], signal)("cat data/result")).stdout).toBe("你好");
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
