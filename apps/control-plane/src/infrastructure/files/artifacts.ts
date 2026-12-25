import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export type ArtifactKey = { sessionId: string; id: string; bytes: number; sha256: string };
export interface ArtifactStorage {
  put(key: ArtifactKey, data: Buffer): Promise<void>;
  get(key: ArtifactKey): Promise<Buffer>;
}

function verify(key: ArtifactKey, data: Buffer) {
  if (data.length !== key.bytes || createHash("sha256").update(data).digest("hex") !== key.sha256)
    throw new Error("Artifact integrity check failed");
}

export function localArtifacts(root: string): ArtifactStorage {
  async function path(key: ArtifactKey, create: boolean) {
    if (!Number.isInteger(key.bytes) || key.bytes < 1 || key.bytes > 5242880)
      throw new Error("Invalid artifact size");
    const dir = join(root, z.uuid().parse(key.sessionId).toLowerCase());
    const file = join(dir, z.uuid().parse(key.id).toLowerCase());
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid artifact directory");
    return file;
  }
  return {
    async put(key, data) {
      verify(key, data);
      const handle = await open(await path(key, true), "wx", 0o600);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
    async get(key) {
      const file = await path(key, false);
      const handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== key.bytes || stat.nlink !== 1)
          throw new Error("Invalid artifact file");
        const data = await handle.readFile();
        verify(key, data);
        return data;
      } finally {
        await handle.close();
      }
    },
  };
}

export const artifacts: ArtifactStorage = localArtifacts(
  process.env.NAVI_ARTIFACT_DIR ||
    fileURLToPath(new URL("../../../.local/artifacts", import.meta.url)),
);
