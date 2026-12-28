import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { workspaceServer } from "../../apps/agent-server/src/workspace/server.ts";

it("rejects unknown credentials, foreign scopes, unrelated targets and user paths outside the volume", async () => {
  const token = randomUUID();
  const valid = {
    target: {
      model: "test",
      ref: "a".repeat(64),
      cloud: { storage: "agenticfs", allowInternet: false, workRoot: "volume" },
    },
    sessionId: randomUUID(),
    sandboxScope: "b".repeat(64),
    id: "sbx-test",
  };
  vi.stubEnv("NAVI_AGENTICFS_ROOT", "/no-such-volume");
  vi.stubEnv("NAVI_AGENTICFS_TARGETS", valid.target.ref);
  vi.stubEnv("NAVI_AGENTICFS_SCOPE", valid.sandboxScope);
  const server = workspaceServer(token);
  try {
    const request = (payload: object, auth: string = token) =>
      server.inject({
        url: "/volume",
        method: "POST",
        headers: { authorization: `Bearer ${auth}` },
        payload,
      });
    expect((await request({ ...valid, storageScope: "c".repeat(64) })).statusCode).toBe(403);
    expect(
      (
        await request({ ...valid, sandboxScope: "c".repeat(64), storageScope: valid.sandboxScope })
      ).json(),
    ).toEqual({ state: "unavailable" });
    expect((await request(valid, "wrong")).statusCode).toBe(403);
    expect((await request({ ...valid, sandboxScope: "c".repeat(64) })).statusCode).toBe(403);
    expect(
      (await request({ ...valid, target: { ...valid.target, ref: "c".repeat(64) } })).statusCode,
    ).toBe(403);
    expect((await request({ ...valid, path: "../another" })).statusCode).toBe(400);
    expect((await request({ ...valid, sessionId: "../another" })).statusCode).toBe(400);
    expect((await request(valid)).json()).toEqual({ state: "unavailable" });
  } finally {
    await server.close();
    vi.unstubAllEnvs();
  }
});
