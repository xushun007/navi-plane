import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { localPrincipal } from "../../apps/control-plane/src/http/identity.ts";
import { run } from "../../packages/protocol/src/index.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "accepts only one continuation per interruption while honoring committed retries",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw new Error("Use an isolated test database");
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
    try {
      const session = await store.createSession(localPrincipal, null);
      const url = `/v1/sessions/${session.id}/runs`;
      const send = (key: string, continueFrom?: string, text = "继续") =>
        app.inject({
          method: "POST",
          url,
          headers: { "idempotency-key": key },
          payload: { text, continueFrom },
        });
      const history = async () =>
        run.array().parse((await app.inject({ method: "GET", url })).json());
      const stale = { code: "STALE_CONTINUATION" };
      expect((await send(randomUUID(), "invalid")).statusCode).toBe(400);
      expect((await send(randomUUID(), randomUUID())).json()).toEqual(stale);
      const original = run.parse((await send(randomUUID(), undefined, "原问题")).json());
      expect((await send(randomUUID(), original.id)).json()).toEqual(stale);
      const lease = await store.claim(original.id);
      if (!lease) throw new Error("Missing original lease");
      await store.finish(lease, "INTERRUPTED");
      const keys = [randomUUID(), randomUUID()];
      const results = await Promise.all(keys.map((key) => send(key, original.id)));
      expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
      const winner = results.findIndex((result) => result.statusCode === 200);
      const accepted = run.parse(results[winner].json());
      expect(results[1 - winner].json()).toEqual(stale);
      expect((await history()).map((item) => item.id)).toEqual([original.id, accepted.id]);
      await store.cancelRun(localPrincipal, accepted.id);
      // Both an obsolete interruption and the latest non-interrupted run must be rejected,
      // even after the unique RUNNING constraint stops protecting the session.
      for (const id of [original.id, accepted.id]) {
        const conflict = await send(randomUUID(), id);
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json()).toEqual(stale);
      }
      const replay = await send(keys[winner], original.id);
      expect(replay.statusCode).toBe(200);
      expect(replay.json()).toMatchObject({ id: accepted.id, status: "CANCELLED" });
      expect((await send(keys[winner], original.id, "其他内容")).json()).toEqual({
        code: "KEY_CONFLICT",
      });
      expect(await history()).toHaveLength(2);
      const ordinary = run.parse((await send(randomUUID())).json());
      expect(ordinary.id).not.toBe(accepted.id);
      await store.cancelRun(localPrincipal, ordinary.id);
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
