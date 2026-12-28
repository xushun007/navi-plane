import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { restoreStream } from "../../apps/agent-server/src/sandbox/checkpoint.ts";
import {
  captureCommand,
  decodeSnapshot,
  reconcileCommand,
  restoreCommand,
  syncInputsCommand,
} from "../../apps/agent-server/src/sandbox/transfer.ts";
import {
  decodeState,
  encodeState,
  maxSnapshotBytes,
  RecordReader,
} from "../../apps/agent-server/src/workspace/work-file.ts";
import { workspaceLimits } from "../../packages/protocol/src/public.ts";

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
  expect(command).toMatch(/^(?:\/usr\/bin\/)?python3 -I -S - \/ user /);
  const local = command
    .replace(/^\/usr\/bin\/python3 /, "python3 ")
    .replace(" - / user ", ' - . "$1" ');
  const result = await execute("/bin/sh", ["-c", local, "sh", userInfo().username], {
    cwd: root,
    maxBuffer: maxSnapshotBytes,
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
it("round-trips legacy 16 MiB checkpoints", async () => {
  const data = Buffer.alloc(2 * 1024 * 1024).toString("base64");
  const state = { ...empty, files: Array.from({ length: 8 }, (_, i) => [`/work/file${i}`, data]) };
  await restore(state);
  const snapshot = decodeSnapshot(await guest(captureCommand()));
  expect(snapshot.files).toHaveLength(8);
  expect(snapshot.files.every(([, content]) => content === data)).toBe(true);
});
it("round-trips staged snapshots across split records and rejects incomplete or trailing data", async () => {
  const files: Array<[string, string]> = Array.from({ length: 2050 }, (_, i) => [
    `/work/中文/文件-${i}`,
    "YWJj",
  ]);
  const state = { files, directories: ["/work/中文"] };
  const encoded = encodeState(state);
  const bytes = Buffer.isBuffer(encoded) ? encoded : Buffer.concat([...encoded]);
  expect(decodeState(bytes)).toEqual(state);
  expect(() => decodeState(bytes.subarray(0, -1))).toThrow();
  expect(() => decodeState(Buffer.concat([bytes, Buffer.from("extra")]))).toThrow();
  await writeFile(
    join(root, "tmp/.navi-restore.json"),
    Buffer.from(await new Response(restoreStream(state, [["note", "ok"]])).arrayBuffer()),
  );
  await guest(restoreCommand());
  const path = `/tmp/navi-${randomUUID()}.snapshot`;
  await guest(captureCommand(path));
  const result = await readFile(join(root, path));
  const reader = new RecordReader();
  for (let i = 0; i < result.length; i += 13) reader.push(result.subarray(i, i + 13));
  expect(new Map(reader.finish().files)).toEqual(new Map(files));
  expect(await readFile(join(root, "input/note"), "utf8")).toBe("ok");
}, 15000);
it("enforces the 500 MiB total independently of the number of files", () => {
  expect(workspaceLimits.maxBytes).toBe(500 * 1024 * 1024);
  expect(workspaceLimits.maxEntries).toBe(100000);
  const reader = new RecordReader();
  reader.push(Buffer.from("NAVI2\n"));
  const data = Buffer.alloc(2 * 1024 * 1024).toString("base64");
  for (let i = 0; i < 250; i++) reader.push(Buffer.from(`["/work/${i}","${data}"]\n`));
  expect(() => reader.push(Buffer.from('["/work/extra","YQ=="]\n'))).toThrow("Oversized files");
}, 30000);
it("rejects a file over 2 MiB even below the total limit", async () => {
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
  const state = { files: [["/work/data", bytes.toString("base64")]], directories: [] };
  expect(() => decodeSnapshot(JSON.stringify(state))).toThrow("Invalid sandbox snapshot");
  await expect(restore({ ...state, attachments: [] })).rejects.toThrow();
  await restore(empty);
  await writeFile(join(root, "work/data"), bytes);
  await expect(guest(captureCommand())).rejects.toThrow();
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
  // JSON delimiters that occur inside a valid filename do not consume the structural budget.
  const paths = Array.from({ length: workspaceLimits.maxEntries }, (_, i) => `/work/,"[{,${i}`);
  expect(decodeSnapshot(JSON.stringify({ directories: paths, files: [] })).directories).toEqual(
    paths,
  );
  expect(() => decodeSnapshot(`{"files":[${"[],".repeat(10000)}[]],"directories":[]}`)).toThrow(
    "Invalid sandbox snapshot",
  );
  for (const invalid of [
    { files: [["/work/../escape", ""]] },
    { files: [["/work/hidden/data", ""]] },
    { files: [["/work/a", ""]], directories: ["/work/a"] },
    { files: [["/work/a", "secret!"]] },
    { directories: ["/work/sub", "/work/sub/node_modules"] },
    {
      files: [["/work/extra", ""]],
      directories: Array.from({ length: workspaceLimits.maxEntries }, (_, i) => `/work/${i}`),
    },
  ]) {
    expect(() =>
      decodeSnapshot(JSON.stringify({ directories: [], files: [], ...invalid })),
    ).toThrow("Invalid sandbox snapshot");
  }
});

async function reconcile(state: unknown) {
  const stage = `/tmp/navi-${randomUUID()}.json`;
  const file = join(root, stage);
  await writeFile(file, JSON.stringify(state));
  const command = reconcileCommand(stage);
  expect(command).toMatch(/^\/usr\/bin\/python3 -I -S/);
  await guest(command);
  await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
}

it("merges the checkpoint in place, retaining dependencies, executable bits and background files", async () => {
  const initial = {
    directories: ["/work/src", "/work/obsolete"],
    files: [
      ["/work/src/a", "YQ=="],
      ["/work/src/b", "Yg=="],
      ["/work/obsolete/unused", "Yw=="],
    ],
    attachments: [["secret.txt", "private"]],
  };
  await restore(initial);
  const edited = join(root, "work/src/a");
  const unchanged = join(root, "work/src/b");
  await chmod(edited, 0o700);
  const pinned = await stat(unchanged);
  const transient = join(root, "work/src/node_modules");
  await mkdir(transient);
  await writeFile(join(transient, "cache"), "kept");
  await symlink("./cache", join(transient, "symlink"));
  await writeFile(join(root, "tmp/daemon"), "alive");
  const next = {
    directories: ["/work/new", "/work/src"],
    files: [
      ["/work/new/c", "Yw=="],
      ["/work/src/a", "ZA=="],
      ["/work/src/b", "Yg=="],
    ],
  };
  await reconcile({ ...next, attachments: [["fresh.txt", "current"]] });
  expect(decodeSnapshot(await guest(captureCommand()))).toEqual(next);
  expect((await stat(edited)).mode & 0o100).toBe(0o100);
  expect((await stat(unchanged)).ino).toBe(pinned.ino);
  expect(await readFile(join(root, "tmp/daemon"), "utf8")).toBe("alive");
  expect(await readFile(join(transient, "symlink"), "utf8")).toBe("kept");
  await expect(stat(join(root, "input/secret.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(root, "input/fresh.txt"), "utf8")).toBe("current");
  await reconcile({ ...next, attachments: [] });
  await expect(stat(join(root, "input/fresh.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not write through links left by an earlier command", async () => {
  await restore(empty);
  const path = join(root, "work/src");
  const victim = join(root, "tmp/victim");
  await writeFile(victim, "outside");
  const state = { ...empty, directories: ["/work/src"], files: [["/work/src/victim", "YQ=="]] };
  await symlink("../tmp", path);
  await expect(reconcile(state)).rejects.toThrow();
  await rm(path);
  await mkdir(path);
  await link(victim, join(path, "victim"));
  await expect(reconcile(state)).rejects.toThrow();
  expect(await readFile(victim, "utf8")).toBe("outside");
});

it("refuses a replaced attachment directory and unsafe staging names", async () => {
  await restore(empty);
  await chmod(join(root, "input"), 0o700);
  await rm(join(root, "input"), { recursive: true });
  await symlink("./tmp", join(root, "input"));
  await expect(reconcile({ ...empty, attachments: [["victim", "data"]] })).rejects.toThrow();
  await expect(stat(join(root, "tmp/victim"))).rejects.toMatchObject({ code: "ENOENT" });
  for (const path of ["../../tmp/restore", "/tmp/navi-$USER.json", "/tmp/navi-foo.json"]) {
    expect(() => reconcileCommand(path)).toThrow();
  }
});

// Opt in on a machine with at least 2 GiB of temporary storage.
it.runIf(process.env.NAVI_LARGE_WORKSPACE_TEST === "1")(
  "restores and captures 500 MiB through the actual guest scripts",
  async () => {
    const { createReadStream, createWriteStream } = await import("node:fs");
    const { pipeline } = await import("node:stream/promises");
    const data = Buffer.alloc(2 * 1024 * 1024, 65).toString("base64");
    const files: Array<[string, string]> = Array.from({ length: 250 }, (_, i) => [
      `/work/file${i}`,
      data,
    ]);
    const upload = restoreStream({ files, directories: [] }, []);
    await pipeline(upload, createWriteStream(join(root, "tmp/.navi-restore.json")));
    await guest(restoreCommand());
    const stage = `/tmp/navi-${randomUUID()}.snapshot`;
    await guest(captureCommand(stage));
    const reader = new RecordReader();
    for await (const chunk of createReadStream(join(root, stage))) reader.push(chunk);
    const snapshot = reader.finish();
    expect(snapshot.files).toHaveLength(250);
    expect(snapshot.files.every(([, value]) => value === data)).toBe(true);
    await writeFile(join(root, "work/extra"), "x");
    await expect(guest(captureCommand(`/tmp/navi-${randomUUID()}.snapshot`))).rejects.toThrow();
  },
  120000,
);

it("refreshes attachments without ever reconciling a mounted /work or exporting Git metadata", async () => {
  await mkdir(join(root, "work"));
  await mkdir(join(root, "work/.navi-git"));
  await writeFile(join(root, "work/.git"), "linked worktree");
  await writeFile(join(root, "work/current"), "current");
  for (const reuse of [false, true]) {
    const stage = reuse ? `/tmp/navi-${randomUUID()}.json` : undefined;
    await writeFile(
      join(root, stage ?? "/tmp/.navi-restore.json"),
      JSON.stringify({
        ...empty,
        files: [["/work/stale", "eA=="]],
        attachments: [["doc", String(reuse)]],
      }),
    );
    const command = syncInputsCommand(stage);
    expect(command).not.toContain("shutil.rmtree");
    await guest(command);
    expect(await readFile(join(root, "input/doc"), "utf8")).toBe(String(reuse));
    expect(decodeSnapshot(await guest(captureCommand(undefined, true)))).toEqual({
      directories: [],
      files: [["/work/current", Buffer.from("current").toString("base64")]],
    });
  }
});

it("restores exact read-only binary originals on a new guest and clears them on reuse", async () => {
  const data = Buffer.from([0, 255, 10, 13, 128]);
  await restore({ ...empty, attachments: [["sales.xlsx", data.toString("base64"), "base64"]] });
  const path = join(root, "input/sales.xlsx");
  expect(await readFile(path)).toEqual(data);
  expect((await stat(path)).mode & 0o777).toBe(0o444);
  expect((await stat(join(root, "input"))).mode & 0o777).toBe(0o555);
  expect(decodeSnapshot(await guest(captureCommand()))).toEqual({ directories: [], files: [] });
  await reconcile(empty);
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});
