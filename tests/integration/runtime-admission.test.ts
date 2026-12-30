import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { executionProtocol } from "../../packages/protocol/src/internal.ts";
import { dashboard } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "drains only the authorized process across controllers and rejects stale decisions",
  async () => {
    const node = {
      runtimeId: randomUUID(),
      executionProtocol,
      active: 0,
      capacity: 4,
      target: null,
      endpoint: "http://localhost",
    };
    const other = { ...node, runtimeId: randomUUID() };
    let current = node;
    const server = createServer((_, res) => res.end(JSON.stringify(current)));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const tenantId = randomUUID();
    const accounts = [true, false].map((manageRuntimes, i) => ({
      tenantId,
      ownerId: `user${i}`,
      username: `user${i}`,
      password: randomUUID(),
      manageRuntimes,
    }));
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", JSON.stringify(accounts));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const first = await import("../../apps/control-plane/src/storage.ts");
    vi.resetModules();
    const second = await import("../../apps/control-plane/src/storage.ts");
    function headers(index: number) {
      const user = accounts[index];
      return {
        authorization: `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`,
      };
    }
    async function read(index = 0) {
      return dashboard.parse(
        (await app.inject({ url: "/v1/dashboard", headers: headers(index) })).json(),
      );
    }
    const url = `/v1/runtimes/${node.runtimeId}/admission`;
    function decide(paused: boolean, revision: string | null, index = 0) {
      return app.inject({
        url,
        method: "POST",
        headers: headers(index),
        payload: { paused, revision },
      });
    }
    const actor = { tenantId, ownerId: accounts[1].ownerId };
    const ids: string[] = [];
    async function reserve() {
      const result = await second.submit(actor, null, "test", randomUUID());
      if (!result || typeof result === "string") throw Error();
      ids.push(result.data.id);
      const lease = await second.claim(result.data.id);
      if (!lease) throw Error();
      return lease;
    }
    try {
      expect((await read(1)).canManageRuntimes).toBe(false);
      expect((await read()).canManageRuntimes).toBe(true);
      expect((await decide(true, null, 1)).statusCode).toBe(403);
      expect(
        (
          await app.inject({
            url,
            method: "POST",
            headers: { ...headers(0), origin: "https://other.invalid" },
            payload: { paused: true, revision: null },
          })
        ).statusCode,
      ).toBe(403);
      const active = await reserve();
      expect(await second.dispatch(active, [node])).toBe(node);
      const preflight = await reserve();
      const race = await Promise.all([decide(true, null), decide(true, null)]);
      expect(race.map((r) => r.statusCode).sort()).toEqual([204, 409]);
      const state = (await read()).nodes[0].admission;
      expect(state).toMatchObject({ paused: true, reserved: 1 });
      if (!state?.revision) throw Error();
      expect(await second.dispatch(preflight, [node, other])).toBe(other);
      expect(await second.dispatch(await reserve(), [node])).toBeUndefined();
      expect(await second.renew(active)).toBe(true);
      expect(await second.succeed(active, null)).toBe(true);
      expect((await read()).nodes[0].admission).toMatchObject({ paused: true, reserved: 0 });
      expect((await decide(false, null)).statusCode).toBe(409);
      expect((await decide(false, state.revision)).statusCode).toBe(204);
      expect(await second.dispatch(await reserve(), [node])).toBe(node);
      expect((await decide(true, null)).statusCode).toBe(409);
      current = other;
      expect(
        (
          await decide(
            true,
            (await first.runtimeState([node.runtimeId])).get(node.runtimeId)?.revision ?? null,
          )
        ).statusCode,
      ).toBe(409);
      expect((await read()).nodes[0].admission?.paused).toBe(false);
    } finally {
      await Promise.all(ids.map((id) => second.cancelRun(actor, id)));
      await app.close();
      server.closeAllConnections();
      server.close();
      await Promise.all([first.closeStore(), second.closeStore()]);
      vi.unstubAllEnvs();
    }
  },
  20000,
);
