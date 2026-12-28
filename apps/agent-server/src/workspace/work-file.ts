import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { artifact, workspaceLimits } from "@navi/protocol/public";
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
      const state = shellState.parse(JSON.parse(decoder.decode(await handle.readFile())));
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
