import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { dashboard } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "keeps fenced Run evidence when a session changes its sandbox and redacts cross-owner diagnostics",
  async () => {
    const owner = { tenantId: randomUUID(), ownerId: "operator" };
    const password = randomUUID();
    const users = [owner, { ...owner, ownerId: "other" }, { ...owner, tenantId: randomUUID() }].map(
      (actor, i) => ({ ...actor, username: `user${i}`, password }),
    );
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", JSON.stringify(users));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { client } = await import(
      "../../apps/control-plane/src/infrastructure/postgres/database.ts"
    );
    const get = (i: number, url = "/v1/dashboard") =>
      app.inject({
        url,
        headers: {
          authorization: `Basic ${Buffer.from(`user${i}:${password}`).toString("base64")}`,
        },
      });
    try {
      const target = {
        model: "cloud",
        sandbox: true,
        ref: "a".repeat(64),
        cloud: { allowInternet: false },
      };
      const created = await store.submit(owner, target, "private request", randomUUID());
      if (!created || typeof created === "string") throw Error("Missing run");
      const { id, sessionId } = created.data;
      const lease = await store.claim(id);
      if (!lease) throw Error("No lease");
      const runtimeId = randomUUID();
      const sandboxScope = "b".repeat(64);
      const trace = { id: randomUUID().replaceAll("-", ""), project: "c".repeat(64) };
      const info = {
        id: `guest-${randomUUID()}`,
        state: "running" as const,
        sandboxScope,
        idleSeconds: 900,
        retentionSeconds: 7200,
      };
      expect(
        await store.dispatch(lease, [
          {
            runtimeId,
            capacity: 4,
            active: 0,
            target,
            endpoint: "http://127.0.0.1:1",
            sandboxScope,
          },
        ]),
      ).toBeDefined();
      expect(await store.recordSandbox(lease, info)).toBe(true);
      expect(await store.attachTrace(lease, trace)).toBe(true);
      await store.finish(lease, "INTERRUPTED", "private error");
      // Simulate a later reconciliation and replacement, then a late old worker.
      const next = `replacement-${randomUUID()}`;
      await client`UPDATE sessions SET sandbox_writer=NULL,sandbox=jsonb_set(sandbox,'{id}',to_jsonb(${next}::text)) WHERE id=${sessionId}`;
      expect(await store.recordSandbox(lease, { ...info, id: next })).toBe(false);
      const res = await get(0);
      expect(res.statusCode).toBe(200);
      expect(dashboard.parse(res.json()).incidents).toMatchObject([
        {
          id,
          sessionId,
          runtimeId,
          traceId: trace.id,
          observedSandboxId: info.id,
          sessionSandbox: { id: next, state: "running" },
        },
      ]);
      for (const secret of ["private", trace.project, sandboxScope, "127.0.0.1"])
        expect(res.body).not.toContain(secret);
      for (const other of [1, 2]) {
        const foreign = await get(other);
        expect(dashboard.parse(foreign.json()).incidents).toEqual([]);
        for (const ref of [runtimeId, trace.id, info.id, next, id, sessionId])
          expect(foreign.body).not.toContain(ref);
        expect((await get(other, `/v1/runs/${id}/trace`)).statusCode).toBe(404);
      }
      expect((await get(0, `/v1/runs/${id}/trace`)).statusCode).toBe(503);
      // A pre-migration Run has no historical evidence even with a live session binding.
      await client`UPDATE runs SET observed_sandbox_id=NULL WHERE id=${id}`;
      expect(dashboard.parse((await get(0)).json()).incidents[0].observedSandboxId).toBeNull();
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
