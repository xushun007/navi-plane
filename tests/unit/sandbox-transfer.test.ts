import { execFile } from "node:child_process";
import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  captureCommand,
  decodeSnapshot,
  restoreCommand,
} from "../../apps/agent-server/src/sandbox/transfer.ts";

let root: string;
const execute = promisify(execFile);
const empty = { directories: [], files: [], attachments: [] };
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "navi-transfer-"));
  await mkdir(join(root, "tmp"));
});
afterEach(async () => {
  await chmod(join(root, "input"), 0o700).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

// Run the actual guest scripts, substituting a temporary filesystem root and local uid.
async function guest(command: string) {
  expect(command).toMatch(/^python3 -I -S - \/ user /);
  const local = command.replace(" - / user ", ' - . "$1" ');
  const result = await execute("/bin/sh", ["-c", local, "sh", userInfo().username], {
    cwd: root,
    maxBuffer: 4 * 1024 * 1024,
  });
  return result.stdout;
}
async function restore(state: unknown) {
  await writeFile(join(root, "tmp/.navi-restore.json"), JSON.stringify(state));
  return guest(restoreCommand());
}
it("round-trips bytes, nested paths and empty folders, excludes attachments and caches", async () => {
  const path = "/work/子目录/$(touch surprised).bin";
  const state = { directories: ["/work/empty", "/work/子目录"], files: [[path, "AP8="]] };
  await restore({ ...state, attachments: [["a.txt", "中文\r\n"]] });
  await expect(readFile(join(root, "tmp/.navi-restore.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readFile(join(root, "input/a.txt"), "utf8")).toBe("中文\r\n");
  for (const name of [".git", ".venv", "node_modules", "__pycache__"]) {
    const transient = join(root, "work/子目录", name);
    await mkdir(transient);
    await symlink("../missing", join(transient, "link"));
  }
  expect(decodeSnapshot(await guest(captureCommand()))).toEqual(state);
});
it("enforces the 2 MiB boundary on both sides", async () => {
  const data = Buffer.alloc(2 * 1024 * 1024).toString("base64");
  const state = { ...empty, files: [["/work/file", data]] };
  await restore(state);
  const snapshot = decodeSnapshot(await guest(captureCommand()));
  expect(snapshot.files[0]?.[1] === data).toBe(true);
  await writeFile(join(root, "work/more"), "x");
  await expect(guest(captureCommand())).rejects.toThrow();
  snapshot.files.push(["/work/more", "eA=="]);
  expect(() => decodeSnapshot(JSON.stringify(snapshot))).toThrow("Invalid sandbox snapshot");
});
it("refuses symlinks, hard links and FIFOs", async () => {
  await restore(empty);
  const target = join(root, "work/other");
  const source = join(root, "tmp/source");
  await writeFile(source, "outside");
  await symlink(source, target);
  await expect(guest(captureCommand())).rejects.toThrow();
  await rm(target);
  await link(source, target);
  await expect(guest(captureCommand())).rejects.toThrow();
  await rm(target);
  await execute("mkfifo", [target]);
  await expect(guest(captureCommand())).rejects.toThrow();
});
it("rejects traversal in restore inputs", async () => {
  await expect(restore({ ...empty, attachments: [["../tmp/new", "x"]] })).rejects.toThrow();
  await expect(readFile(join(root, "tmp/new"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("does not restore through a pre-existing work symlink", async () => {
  await symlink("tmp", join(root, "work"));
  await expect(restore({ ...empty, files: [["/work/new", ""]] })).rejects.toThrow();
  await expect(readFile(join(root, "tmp/new"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("checks guest responses independently before they reach the checkpoint", () => {
  for (const invalid of [
    { files: [["/work/../escape", ""]] },
    { files: [["/work/hidden/data", ""]] },
    { files: [["/work/a", ""]], directories: ["/work/a"] },
    { files: [["/work/a", "secret!"]] },
    { directories: ["/work/sub", "/work/sub/node_modules"] },
    {
      files: [["/work/extra", ""]],
      directories: Array.from({ length: 256 }, (_, i) => `/work/${i}`),
    },
  ]) {
    expect(() =>
      decodeSnapshot(JSON.stringify({ directories: [], files: [], ...invalid })),
    ).toThrow("Invalid sandbox snapshot");
  }
});
