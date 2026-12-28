import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { artifact, localWorkspaceLimits, workspaceLimits } from "@navi/protocol/public";
import { z } from "zod";

const storedPath = z
  .string()
  .startsWith("/work/")
  .max(512)
  .refine((p) => !p.split("/").includes(".."));
// Bound encoded I/O separately. Reserve space for per-file base64 padding,
// UTF-8 paths (up to 512 code units each), JSON framing and Bash output.
export const maxSnapshotBytes =
  4 * Math.ceil(workspaceLimits.maxBytes / 3) + workspaceLimits.maxEntries * 2048 + 128 * 1024;

export const shellState = z
  .object({
    files: z.array(z.tuple([storedPath, z.base64()])).max(workspaceLimits.maxEntries),
    directories: z.array(storedPath).max(workspaceLimits.maxEntries),
  })
  .refine(({ files, directories }) => {
    if (files.length + directories.length > workspaceLimits.maxEntries) return false;
    let total = 0;
    for (const [, encoded] of files) {
      const size = Buffer.byteLength(encoded, "base64");
      total += size;
      if (size > workspaceLimits.maxFileBytes || total > workspaceLimits.maxBytes) return false;
    }
    return true;
  });

function workPath(path: string) {
  const relative = path.startsWith("/work/") ? path.slice(6) : path.replace(/^\.\//, "");
  if (
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(relative) ||
    /[\\\p{Cc}\p{Cs}]/u.test(relative) ||
    relative.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid work path");
  return storedPath.parse(`/work/${relative}`);
}

// The virtual name is only a key in the last committed interpreter state.
// Never resolve it against a host path, including the SDK's working directory.
export async function readWorkFile(cwd: string, path: string): Promise<string> {
  try {
    const key = workPath(path);
    const handle = await open(
      join(cwd, ".navi-shell.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > maxSnapshotBytes ||
        (process.getuid && stat.uid !== process.getuid()) ||
        stat.mode & 0o022
      )
        throw new Error("Unsafe state");
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      const state = decodeState(await handle.readFile());
      const matches = state.files.filter(([name]) => name === key);
      if (matches.length !== 1 || state.directories.includes(key)) throw new Error("Missing file");
      const value = decoder.decode(Buffer.from(matches[0][1], "base64"));
      if (value.includes("\0")) throw new Error("Binary file");
      return artifact.shape.content.parse(value);
    } finally {
      await handle.close();
    }
  } catch {
    throw new Error("Cannot read saved UTF-8 text from /work");
  }
}

// A base64-encoded 500 MiB checkpoint exceeds V8's maximum string length.
// Keep small snapshots compatible. Larger ones use bounded records and an
// explicit trailer so a truncated download cannot publish a partial tree.
type State = z.infer<typeof shellState>;
const magic = "NAVI2\n";
export const legacyLimit = 28 * 1024 * 1024;
export function segmented(state: State) {
  return (
    state.directories.length + state.files.length > localWorkspaceLimits.maxEntries ||
    state.files.reduce((n, [, data]) => n + data.length, 0) > 23 * 1024 * 1024
  );
}

export type GuestInput = [name: string, content: string, encoding?: "base64"];
export function* records(state: State, attachments?: GuestInput[]) {
  yield Buffer.from(magic);
  if (attachments) yield Buffer.from(`${JSON.stringify(attachments)}\n`);
  for (const dir of state.directories) yield Buffer.from(`${JSON.stringify(dir)}\n`);
  for (const file of state.files) yield Buffer.from(`${JSON.stringify(file)}\n`);
  yield Buffer.from("END\n");
}
export function encodeState(state: State) {
  return segmented(state) ? records(state) : Buffer.from(JSON.stringify(state));
}

export class RecordReader {
  private readonly state: State = { files: [], directories: [] };
  private pending: Buffer[] = [];
  private length = 0;
  private bytes = 0;
  private raw = 0;
  private header = false;
  private done = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  push(chunk: Buffer) {
    this.bytes += chunk.length;
    if (this.bytes > maxSnapshotBytes) throw Error("Oversized snapshot");
    let start = 0;
    while (start < chunk.length) {
      const index = chunk.indexOf(10, start);
      const part = chunk.subarray(start, index < 0 ? chunk.length : index);
      this.length += part.length;
      if (this.length > 4 * Math.ceil(workspaceLimits.maxFileBytes / 3) + 2048)
        throw Error("Oversized record");
      this.pending.push(part);
      if (index < 0) return;
      const line = this.decoder.decode(
        this.pending.length === 1 ? part : Buffer.concat(this.pending),
      );
      this.pending = [];
      this.length = 0;
      start = index + 1;
      if (this.done) throw Error("Unexpected trailing data");
      if (!this.header) {
        if (line !== "NAVI2") throw Error("Missing header");
        this.header = true;
        continue;
      }
      if (line === "END") {
        this.done = true;
        continue;
      }
      if (this.state.files.length + this.state.directories.length >= workspaceLimits.maxEntries)
        throw Error("Too many entries");
      // Only a path string or a pair of strings is accepted. Avoid parsing
      // arbitrarily nested arrays from an untrusted guest.
      if (line.startsWith('"') && line.length <= 3074)
        this.state.directories.push(storedPath.parse(JSON.parse(line)));
      else {
        if (
          !line.startsWith('["') ||
          line.indexOf('","') < 0 ||
          line.indexOf('","') > 3074 ||
          !line.endsWith('"]')
        )
          throw Error("Invalid record");
        const split = line.indexOf('","');
        const path = storedPath.parse(JSON.parse(line.slice(1, split + 1)));
        const data = line.slice(split + 3, -2);
        const size = Buffer.byteLength(data, "base64");
        this.raw += size;
        if (size > workspaceLimits.maxFileBytes || this.raw > workspaceLimits.maxBytes)
          throw Error("Oversized files");
        this.state.files.push([path, data]);
      }
    }
  }
  finish() {
    if (!this.done || this.length) throw Error("Incomplete snapshot");
    return shellState.parse(this.state);
  }
}
export function decodeState(bytes: Buffer) {
  if (bytes.subarray(0, magic.length).toString() === magic) {
    const reader = new RecordReader();
    reader.push(bytes);
    return reader.finish();
  }
  if (bytes.length > legacyLimit) throw Error("Oversized legacy checkpoint");
  return shellState.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}
