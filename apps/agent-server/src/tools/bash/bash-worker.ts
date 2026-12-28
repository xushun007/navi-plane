// One disposable interpreter per invocation. Never mount the real workspace.

import { Bash, InMemoryFs, MountableFs, OverlayFs } from "just-bash";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const { command, files, directories, attachments, workspaceLimits } = JSON.parse(input) as {
  command: string;
  workspaceLimits: typeof import("@navi/protocol/public").localWorkspaceLimits;
  files: [string, string][];
  directories: string[];
  attachments: [string, string][];
};
const memory = new InMemoryFs();
const fs = new MountableFs({ base: memory });
const root = process.argv[2];
if (root)
  fs.mount(
    "/repos",
    new OverlayFs({
      root,
      mountPoint: "/",
      readOnly: true,
      allowSymlinks: false,
      maxFileReadSize: 2097152,
    }),
  );
await memory.mkdir("/tmp", { recursive: true });
await memory.mkdir("/work", { recursive: true });
const shell = new Bash({
  fs,
  python: true,
  javascript: true,
  cwd: "/work",
  commands: [
    "echo",
    "cat",
    "printf",
    "ls",
    "mkdir",
    "rmdir",
    "touch",
    "cp",
    "mv",
    "pwd",
    "head",
    "tail",
    "wc",
    "stat",
    "grep",
    "rg",
    "sed",
    "awk",
    "sort",
    "uniq",
    "cut",
    "paste",
    "tr",
    "rev",
    "nl",
    "column",
    "join",
    "tee",
    "find",
    "basename",
    "dirname",
    "tree",
    "du",
    "env",
    "true",
    "false",
    "bash",
    "sh",
    "jq",
    "base64",
    "diff",
    "date",
    "seq",
    "expr",
    "sha256sum",
    "which",
    "xargs",
  ],
  executionLimits: {
    maxExecutionTimeMs: 8000,
    maxPythonTimeoutMs: 6000,
    maxJsTimeoutMs: 6000,
    maxCommandCount: 5000,
    maxLoopIterations: 5000,
    maxOutputSize: 65536,
    maxFileSystemBytes: workspaceLimits.maxBytes + 8388608,
    maxLiveBytes: 33554432,
    maxStringLength: 1048576,
    maxArrayElements: 20000,
  },
});
for (const path of directories) await shell.fs.mkdir(path, { recursive: true });
for (const [path, bytes] of files) await shell.fs.writeFile(path, Buffer.from(bytes, "base64"));
for (const [name, text] of attachments) await shell.fs.writeFile(`/input/${name}`, text);
const { stdout, stderr, exitCode } = await shell.exec(command).catch((error: unknown) => {
  if (error instanceof Error && error.message.startsWith("EROFS:"))
    return { exitCode: 1, stderr: "/repos is read-only", stdout: "" };
  throw error;
});
const next = { files: [] as [string, string][], directories: [] as string[] };
let bytes = 0;
for (const path of memory.getAllPaths()) {
  if (!path.startsWith("/work/")) continue;
  if (
    next.files.length + next.directories.length >= workspaceLimits.maxEntries ||
    path.length > 512
  )
    throw Error("File limit");
  const stat = await shell.fs.lstat(path);
  if (stat.isDirectory) next.directories.push(path);
  else if (stat.isFile) {
    const data = await shell.fs.readFileBuffer(path);
    bytes += data.byteLength;
    if (data.byteLength > workspaceLimits.maxFileBytes || bytes > workspaceLimits.maxBytes)
      throw Error("Storage limit");
    next.files.push([path, Buffer.from(data).toString("base64")]);
  } else throw Error("Unsupported file");
}
const clip = (value: string) =>
  value.length > 8192 ? `${value.slice(0, 8192)}\n[truncated]` : value;
process.stdout.write(
  JSON.stringify({ state: next, stdout: clip(stdout), stderr: clip(stderr), exitCode }),
);
