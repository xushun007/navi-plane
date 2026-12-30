import { lstat } from "node:fs/promises";
import { session } from "../packages/protocol/src/index.ts";

export const uuid = (value: string) =>
  value === value.toLowerCase() && session.shape.id.safeParse(value).success;

export async function check(path: string, device?: number) {
  const stat = await lstat(path);
  if (
    (device !== undefined && stat.dev !== device) ||
    (process.getuid && process.getuid() !== stat.uid) ||
    (stat.mode & 0o022) !== 0 ||
    !(stat.isDirectory() || (stat.isFile() && stat.nlink === 1))
  ) {
    throw new Error("Unsafe filesystem entry");
  }
  return stat;
}

export async function directory(path: string, device?: number) {
  const stat = await check(path, device);
  if (!stat.isDirectory()) throw new Error("Expected directory");
  return stat;
}
