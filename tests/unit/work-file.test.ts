import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bashSession } from "../../apps/agent-server/src/tools/bash/bash.ts";
import { readWorkFile } from "../../apps/agent-server/src/workspace/work-file.ts";

let cwd: string;
let state: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "navi-work-file-"));
  state = join(cwd, ".navi-shell.json");
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

it("reads only committed virtual files by absolute and relative names", async () => {
  const exec = bashSession(cwd, [], new AbortController().signal);
  const file = "result/周报.txt";
  const text = "数据 42\n";
  expect((await exec(`mkdir result; printf '%s\\n' '数据 42' > ${file}`)).exitCode).toBe(0);
  expect((await exec(`echo discarded > ${file}; false`)).exitCode).not.toBe(0);
  for (const prefix of ["", "./", "/work/"])
    expect(await readWorkFile(cwd, prefix + file)).toBe(text);
  await writeFile(join(cwd, "sample"), "host");
  for (const path of [
    "sample",
    "result",
    "/input/x",
    "/repos/file",
    "/outside/demo",
    "/work/../sample",
    "../x",
    "result//周报.txt",
    "result/./周报.txt",
    "./../sample",
    "file:///x",
    "C:/x",
    "sub\\file",
    "\0",
    "invalid\nname",
    "/work/",
    "",
    "a".repeat(507),
  ]) {
    await expect(readWorkFile(cwd, path)).rejects.toThrow(
      "Cannot read saved UTF-8 text from /work",
    );
  }
});

it("rejects empty, binary, ambiguous, malformed and oversized state entries", async () => {
  const entry = (text: string | Buffer) => ["/work/data", Buffer.from(text).toString("base64")];
  for (const files of [
    [entry("")],
    [entry("abc\0")],
    [entry(Buffer.from([0xff]))],
    [entry("a"), entry("b")],
    [entry("x".repeat(128001))],
    [["/work/data", "!"]],
  ]) {
    await writeFile(state, JSON.stringify({ files, directories: [] }));
    await expect(readWorkFile(cwd, "data")).rejects.toThrow("Cannot read saved");
  }
  const text = "💡".repeat(64000);
  await writeFile(state, JSON.stringify({ files: [entry(text)], directories: [] }));
  expect(await readWorkFile(cwd, "data")).toBe(text);
});

it("does not follow a linked interpreter state", async () => {
  const target = join(cwd, "other");
  await writeFile(target, JSON.stringify({ files: [["/work/data", "YQ=="]], directories: [] }));
  await symlink(target, state);
  await expect(readWorkFile(cwd, "data")).rejects.toThrow("Cannot read saved");
  await rm(state);
  await link(target, state);
  await expect(readWorkFile(cwd, "data")).rejects.toThrow("Cannot read saved");
});
