import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { localPrincipal } from "../../apps/control-plane/src/http/identity.ts";
import { projectHistory } from "../../packages/protocol/src/index.ts";

const url = process.env.NAVI_TEST_DATABASE_URL;

it.skipIf(!url)("denies manual saves and preserves historical project revisions", async () => {
  if (!url) throw new Error("Missing isolated database");
  vi.stubEnv("DATABASE_URL", url);
  vi.stubEnv("NAVI_USERS", "");
  vi.stubEnv("LOG_LEVEL", "silent");
  const { app } = await import("../../apps/control-plane/src/http/app.ts");
  const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
  try {
    const { id } = await store.createSession(localPrincipal, null);
    const result = await store.submit(localPrincipal, id, "test", randomUUID());
    if (!result || typeof result === "string") throw new Error("Missing submission");
    const lease = await store.claim(result.data.id);
    if (!lease) throw new Error("No lease");
    const name = "App.tsx";
    const original = "export default () => <p>v1</p>";
    await store.succeed(lease, null, undefined, [
      { name, content: original },
      { name: "style.css", content: "p{}" },
    ]);
    const run = await store.getRun(localPrincipal, lease.id);
    if (!run) throw new Error("Missing result");
    const [entry, style] = run.files;
    const path = `/v1/sessions/${id}/files/${entry.id}/project-versions`;
    const blocked = await app.inject({
      method: "POST",
      url: path,
      payload: { baseVersion: 1, files: [{ name, content: "untrusted" }] },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toEqual({ code: "READ_ONLY" });
    // Seed revisions created before the public editing API was disabled.
    const save = (content: string, baseVersion = 1, file = name) =>
      store.projectVersions(localPrincipal, id, entry.id, {
        baseVersion,
        files: [{ name: file, content }],
      });
    expect((await app.inject(path)).json()).toEqual([run.files]);
    expect(
      await store.projectVersions({ ...localPrincipal, ownerId: "other" }, id, entry.id),
    ).toBeNull();
    expect((await app.inject(path.replace(entry.id, style.id))).statusCode).toBe(404);
    expect(await save("unknown", 1, "not-found.tsx")).toBe("invalid");
    const responses = await Promise.all([save("first"), save("second")]);
    expect(responses.filter(Array.isArray)).toHaveLength(1);
    expect(responses).toContain("conflict");
    const history = projectHistory.parse((await app.inject(path)).json());
    expect(history).toHaveLength(2);
    expect(history[1][1]).toEqual(style);
    expect(history[1][0].id).not.toBe(entry.id);
    const content = Array.isArray(responses[0]) ? "first" : "second";
    expect((await store.download(localPrincipal, id, history[1][0].id))?.data.toString()).toBe(
      content,
    );
    expect(await save(content)).toEqual(history);
    const restored = projectHistory.parse(await save(original, 2));
    expect(restored).toHaveLength(3);
    expect(restored[2][0].sha256).toEqual(entry.sha256);
    expect((await store.getRun(localPrincipal, lease.id))?.files).toEqual(run.files);
  } finally {
    await app.close();
    await store.closeStore();
    vi.unstubAllEnvs();
  }
});
