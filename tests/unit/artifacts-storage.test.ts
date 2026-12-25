import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { localArtifacts } from "../../apps/control-plane/src/infrastructure/files/artifacts.ts";

it("isolates immutable artifacts and rejects corrupt, missing and redirected content", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-artifacts-"));
  try {
    const files = localArtifacts(root);
    const data = Buffer.from([0, 255, 1]);
    const key = {
      sessionId: randomUUID(),
      id: randomUUID(),
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
    await files.put(key, data);
    expect(await files.get({ ...key, sessionId: key.sessionId.toUpperCase() })).toEqual(data);
    expect(await localArtifacts(root).get(key)).toEqual(data);
    await expect(files.put(key, data)).rejects.toThrow();
    await expect(files.get({ ...key, sessionId: randomUUID() })).rejects.toThrow();
    await expect(files.get({ ...key, id: "../x" })).rejects.toThrow();
    await expect(files.get({ ...key, bytes: 5242881 })).rejects.toThrow("size");
    const other = randomUUID();
    await symlink(join(root, key.sessionId), join(root, other));
    await expect(files.get({ ...key, sessionId: other })).rejects.toThrow();
    const original = join(root, key.sessionId, key.id);
    const redirected = randomUUID();
    await mkdir(join(root, redirected));
    await symlink(original, join(root, redirected, key.id));
    await expect(files.get({ ...key, sessionId: redirected })).rejects.toThrow();
    await writeFile(original, "abc");
    await expect(files.get(key)).rejects.toThrow("integrity");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
