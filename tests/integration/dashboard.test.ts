import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { dashboard } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "reports owned aggregates and bounded, redacted incident samples",
  async () => {
    const actor = { tenantId: randomUUID(), ownerId: "reader" };
    const password = randomUUID();
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", JSON.stringify([{ ...actor, username: "reader", password }]));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { client } = await import(
      "../../apps/control-plane/src/infrastructure/postgres/database.ts"
    );
    const get = (hours = "24") =>
      app.inject({
        url: `/v1/dashboard?hours=${hours}`,
        headers: { authorization: `Basic ${Buffer.from(`reader:${password}`).toString("base64")}` },
      });
    async function submit(owner = actor) {
      const value = await store.submit(owner, null, "secret input", randomUUID());
      if (!value || typeof value === "string") throw Error();
      return value.data;
    }
    try {
      expect((await app.inject("/v1/dashboard")).statusCode).toBe(401);
      expect((await get("48")).statusCode).toBe(400);
      const blank = dashboard.parse((await get()).json());
      expect(blank.p95Ms).toBeNull();
      expect(blank.phaseTimings).toEqual([]);
      expect(blank.nodes).toMatchObject([{ healthy: false, capacity: null }]);
      const ok = await submit();
      const lease = await store.claim(ok.id);
      if (!lease) throw Error();
      await store.append(lease, "secret result", "delta");
      expect(
        await store.succeed(lease, null, { input: 2, output: 3, read: 5, write: 7, cost: null }),
      ).toBe(true);
      await client`UPDATE runs SET context='{"queueMs":0,"modelFirstEventMs":120}'::jsonb,started=started-7200000,finished=started-7198766 WHERE id=${ok.id}`;
      const failed = await submit();
      const dead = await store.claim(failed.id);
      if (!dead) throw Error();
      await store.finish(dead, "FAILED", "secret failure");
      for (const stranger of [
        { ...actor, ownerId: "other" },
        { ...actor, tenantId: randomUUID() },
      ]) {
        const foreign = await submit(stranger);
        await store.cancelRun(stranger, foreign.id);
      }
      const waiting = await submit();
      const res = await get();
      expect(res.headers["cache-control"]).toContain("no-store");
      expect(res.body).not.toContain("secret");
      const summary = dashboard.parse(res.json());
      expect(summary).toMatchObject({
        p95Ms: 1234,
        tokens: 17,
        metered: 1,
        resources: { queued: 1 },
        incidents: [{ id: failed.id, reason: "other" }],
        live: [{ id: waiting.id, phase: "queued" }],
      });
      expect(summary.phaseTimings).toEqual([
        { key: "modelFirstEventMs", samples: 1, p50Ms: 120, p95Ms: 120 },
        { key: "queueMs", samples: 1, p50Ms: 0, p95Ms: 0 },
      ]);
      expect(summary.buckets).toHaveLength(24);
      expect(summary.buckets.reduce((n, b) => n + b.cancelled, 0)).toBe(0);
      expect(summary.buckets.reduce((n, b) => n + b.succeeded, 0)).toBe(1);
      expect(summary.buckets.at(-1)?.failed).toBe(1);
      const short = dashboard.parse((await get("1")).json());
      expect(short.buckets).toHaveLength(12);
      expect(short.metered).toBe(0);
      expect(short.p95Ms).toBeNull();
      expect(short.phaseTimings).toEqual([]);
      expect(dashboard.parse((await get("168")).json()).buckets).toHaveLength(28);
      await store.cancelRun(actor, waiting.id);
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
