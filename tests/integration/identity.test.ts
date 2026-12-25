import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { run, session } from "../../packages/protocol/src/index.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "scopes HTTP resources and idempotency to both tenant and owner across restarts",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw new Error("Use an isolated test database");
    const tenantId = randomUUID();
    const accounts = [
      { tenantId, ownerId: "one" },
      { tenantId, ownerId: "two" },
      { tenantId: randomUUID(), ownerId: "one" },
    ].map((actor, i) => ({ ...actor, username: `user${i}`, password: randomUUID() }));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("NAVI_USERS", JSON.stringify(accounts));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
    const key = randomUUID();
    function call(
      i: number,
      path: string,
      method: "GET" | "POST" | "PUT" = "GET",
      payload?: object,
    ) {
      const user = accounts[i];
      const authorization = `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`;
      return app.inject({
        method,
        url: `/v1${path}`,
        headers: { authorization, "idempotency-key": key },
        payload,
      });
    }
    const created = [];
    try {
      expect((await app.inject("/v1/sessions")).statusCode).toBe(401);
      for (const i of [0, 1, 2]) {
        const body = { text: `message ${i}`, files: [{ name: "input.txt", data: "YWJj" }] };
        const response = await call(i, "/runs", "POST", body);
        expect(response.statusCode).toBe(200);
        const item = run.parse(response.json());
        created.push(item);
        expect((await call(i, "/runs", "POST", body)).json()).toMatchObject({ id: item.id });
        expect((await call(i, "/submission")).json()).toMatchObject({ id: item.id });
      }
      expect(new Set(created.map((item) => item.sessionId)).size).toBe(3);
      const first = created[0];
      const path = `/sessions/${first.sessionId}`;
      const task = `/runs/${first.id}`;
      const lease = await store.claim(first.id);
      if (!lease) throw new Error("Expected a queued run");
      await store.dispatch(lease, [
        {
          runtimeId: randomUUID(),
          endpoint: "http://127.0.0.1:1",
          capacity: 1,
          active: 0,
          target: null,
        },
      ]);
      expect(await store.attachTrace(lease, { id: "a".repeat(32), project: "b".repeat(64) })).toBe(
        true,
      );
      for (const i of [1, 2]) {
        expect(
          session
            .array()
            .parse((await call(i, "/sessions")).json())
            .map((s) => s.id),
        ).toEqual([created[i].sessionId]);
        expect((await call(i, `/submission?sessionId=${first.sessionId}`)).json()).toBeNull();
        expect((await call(i, `${path}/runs`, "POST", { text: "new" })).statusCode).toBe(404);
        expect((await call(i, `${task}/cancel`, "POST")).statusCode).toBe(404);
        expect((await call(i, `${task}/trace`)).statusCode).toBe(404);
      }
      expect(
        await store.succeed(lease, null, undefined, [{ name: "output.txt", content: "result" }]),
      ).toBe(true);
      const [completed] = run.array().parse((await call(0, `${path}/runs`)).json());
      expect(completed.files).toHaveLength(2);
      for (const resource of [
        `${path}/runs`,
        `${task}/events`,
        ...completed.files.map((f) => `${path}/files/${f.id}`),
      ]) {
        for (const i of [1, 2]) expect((await call(i, resource)).statusCode).toBe(404);
        expect((await call(0, resource)).statusCode).toBe(200);
      }
      for (const i of [1, 2])
        expect((await call(i, `${task}/feedback`, "PUT", { value: "up" })).statusCode).toBe(404);
      expect((await call(0, `${task}/feedback`, "PUT", { value: "down" })).statusCode).toBe(200);
      for (const i of [1, 2])
        expect((await call(i, `/runs/${created[i].id}/cancel`, "POST")).statusCode).toBe(200);
      // Startup replays every migration. Re-creating the legacy global index would now fail.
      vi.resetModules();
      const next = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
      try {
        expect(await next.receipt(accounts[0], key)).toMatchObject({ data: { id: first.id } });
        expect(await next.receipt({ tenantId: "local", ownerId: "local" }, key)).toBeNull();
      } finally {
        await next.closeStore();
      }
    } finally {
      for (const [i, item] of created.entries()) await store.cancelRun(accounts[i], item.id);
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
