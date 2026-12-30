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
    const store = await import("../../apps/control-plane/src/storage.ts");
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
      const feed = await call(0, "/executions?scope=active");
      expect(feed.headers["cache-control"]).toContain("no-store");
      expect(feed.json()).toMatchObject({
        items: [{ id: first.id, dispatched: false }],
        more: false,
      });
      expect(feed.json().items[0]).not.toHaveProperty("answer");
      expect((await call(0, "/executions?before=1")).statusCode).toBe(400);
      expect((await call(0, "/executions?scope=history")).json().items).toEqual([]);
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
      expect((await call(0, "/executions")).json().items).toMatchObject([
        { id: first.id, dispatched: true },
      ]);
      const stepId = randomUUID();
      const receiptPath = `${task}/approval/${stepId}`;
      await store.updateSteps(lease, [
        {
          id: stepId,
          tool: "mcp",
          name: "test.lookup",
          status: "running",
          approval: { status: "pending", fields: ["privateField"] },
        },
      ]);
      expect((await call(0, receiptPath)).statusCode).toBe(404);
      const decide = (i: number, allow: boolean) =>
        call(i, `${task}/approval`, "POST", { id: stepId, allow });
      expect((await decide(1, true)).statusCode).toBe(409);
      const retries = await Promise.all([decide(0, false), decide(0, false)]);
      expect(retries.map((r) => r.statusCode)).toEqual([204, 204]);
      expect((await decide(1, false)).statusCode).toBe(409);
      expect((await decide(0, true)).statusCode).toBe(409);
      const saved = (await call(0, receiptPath)).json();
      expect(saved).toEqual({
        id: stepId,
        runId: first.id,
        allow: false,
        owner: { tenantId, ownerId: "one" },
        runtimeId: expect.any(String),
        decidedAt: expect.any(String),
      });
      for (const i of [1, 2]) expect((await call(i, receiptPath)).statusCode).toBe(404);
      expect(await store.attachTrace(lease, { id: "a".repeat(32), project: "b".repeat(64) })).toBe(
        true,
      );
      for (const i of [1, 2]) {
        const sessions = session.array().parse((await call(i, "/sessions")).json());
        expect(sessions.map((s) => s.id)).toEqual([created[i].sessionId]);
        expect(sessions[0].latest).toEqual({ id: created[i].id, status: "RUNNING" });
        expect((await call(i, `/submission?sessionId=${first.sessionId}`)).json()).toBeNull();
        expect((await call(i, `${path}/runs`, "POST", { text: "new" })).statusCode).toBe(404);
        expect((await call(i, `${task}/cancel`, "POST")).statusCode).toBe(404);
        expect((await call(i, `${task}/trace`)).statusCode).toBe(404);
      }
      expect(
        await store.succeed(lease, null, undefined, [{ name: "output.txt", content: "result" }]),
      ).toBe(true);
      expect((await decide(0, false)).statusCode).toBe(204);
      expect((await decide(0, true)).statusCode).toBe(409);
      const [completed] = run.array().parse((await call(0, `${path}/runs`)).json());
      expect(completed.files).toHaveLength(2);
      // Exercise the storage guards directly, without the HTTP cursor check.
      expect((await store.eventPage(accounts[0], first.id, 0)).length).toBeGreaterThan(0);
      const version = "f".repeat(64);
      await store.setSkillPreference(accounts[0], version, false);
      for (const other of accounts.slice(1)) {
        expect(await store.eventPage(other, first.id, 0)).toEqual([]);
        expect(await store.disabledSkills(other)).toEqual([]);
        await store.setSkillPreference(other, version, true);
      }
      expect(await store.disabledSkills(accounts[0])).toEqual([version]);
      await store.setSkillPreference(accounts[0], version, true);
      expect(await store.disabledSkills(accounts[0])).toEqual([]);
      expect((await call(0, "/executions?scope=history")).json().items).toMatchObject([
        { id: first.id, status: "SUCCEEDED" },
      ]);
      expect(
        (await call(0, `/executions?before=${first.started}&id=${first.id}`)).json().items,
      ).toEqual([]);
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
      const bound = await store.createSession(accounts[0], {
        model: "fixture",
        ref: "b".repeat(64),
        sandbox: true,
      });
      const work = `/sessions/${bound.id}/workspace`;
      const state = await store.getWorkspace(accounts[0], bound.id);
      if (!state) throw new Error("Missing workspace");
      const file = { version: store.workspaceVersion(state.ref), path: "main.ts" };
      expect((await call(0, work)).statusCode).toBe(503);
      for (const i of [1, 2]) {
        expect((await call(i, work)).statusCode).toBe(404);
        expect((await call(i, `${work}/file?${new URLSearchParams(file)}`)).statusCode).toBe(404);
        expect(
          (await call(i, `${work}/file`, "PUT", { ...file, content: "other" })).statusCode,
        ).toBe(403);
        expect(await store.commitWorkspace(accounts[i], state.ref, randomUUID())).toBe(
          "STALE_VERSION",
        );
      }
      // A prompt accepted while a new snapshot was being staged must win.
      const submitted = await store.submit(accounts[0], bound.id, "race", randomUUID());
      if (!submitted || typeof submitted === "string") throw new Error("Missing prompt");
      try {
        expect(await store.commitWorkspace(accounts[0], state.ref, randomUUID())).toBe(
          "SESSION_BUSY",
        );
        expect((await store.getWorkspace(accounts[0], bound.id))?.ref).toEqual(state.ref);
      } finally {
        await store.cancelRun(accounts[0], submitted.data.id);
      }
      const latest = session
        .array()
        .parse((await call(0, "/sessions")).json())
        .find((s) => s.id === bound.id)?.latest;
      expect(latest).toEqual({ id: submitted.data.id, status: "CANCELLED" });
      const past = (await call(0, "/executions?scope=history")).json();
      expect(past.items).toMatchObject([
        { id: submitted.data.id, status: "CANCELLED" },
        { id: first.id },
      ]);
      const older = await call(
        0,
        `/executions?scope=history&before=${submitted.data.started}&id=${submitted.data.id}`,
      );
      expect(older.json().items).toMatchObject([{ id: first.id }]);
      // Restart must preserve the scoped idempotency index.
      vi.resetModules();
      const next = await import("../../apps/control-plane/src/storage.ts");
      try {
        expect(await next.getApprovalReceipt(accounts[0], first.id, stepId)).toEqual(saved);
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
