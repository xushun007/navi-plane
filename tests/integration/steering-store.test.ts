import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { localPrincipal } from "../../apps/control-plane/src/identity/provider.ts";
import { applyRunEvent } from "../../packages/protocol/src/events.ts";
import { run, steeringItem } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "keeps steering ordered, scoped and idempotent across HTTP retries, SDK receipts and cancellation",
  async () => {
    const db = process.env.NAVI_TEST_DATABASE_URL;
    if (!db) throw new Error("Expected an isolated test database");
    vi.stubEnv("DATABASE_URL", db);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const notifications: string[] = [];
    const subscription = await store.listenSteering((id) => notifications.push(id));
    const target = { model: "fixture", ref: "a".repeat(64) };
    const first = { id: randomUUID(), text: "Include a chart" };
    const second = { id: randomUUID(), text: "Use SVG" };
    const send = (id: string, payload: object) =>
      app.inject({ method: "POST", url: `/v1/runs/${id}/steer`, payload });
    try {
      const fake = await store.submit(localPrincipal, null, "demo", randomUUID());
      if (!fake || typeof fake === "string") throw new Error("Missing demo");
      expect((await send(fake.data.id, first)).json()).toEqual({ code: "STEERING_UNSUPPORTED" });
      await store.cancelRun(localPrincipal, fake.data.id);
      const unknown = await store.submit(
        localPrincipal,
        { ...target, harness: "Unknown engine" },
        "unsupported",
        randomUUID(),
      );
      if (!unknown || typeof unknown === "string") throw new Error("Missing unknown harness run");
      expect((await send(unknown.data.id, first)).json()).toEqual({ code: "STEERING_UNSUPPORTED" });
      await store.cancelRun(localPrincipal, unknown.data.id);
      const result = await store.submit(localPrincipal, target, "Analyze data", randomUUID());
      if (!result || typeof result === "string") throw new Error("Missing run");
      const initial = result.data;
      const id = initial.id;
      const lease = await store.claim(id);
      if (!lease) throw new Error("Missing lease");
      for (const text of [" ", "x".repeat(1001), "nul\0", "\ud800"]) {
        expect((await send(id, { ...first, text })).statusCode).toBe(400);
      }
      expect((await send(randomUUID(), first)).statusCode).toBe(404);
      const receipts = await Promise.all([send(id, first), send(id, first)]);
      const receipt = steeringItem.parse(receipts[0].json());
      expect(receipt).toMatchObject({ ...first, status: "queued" });
      expect(receipts[1].json()).toEqual(receipt);
      for (const actor of [
        { ...localPrincipal, ownerId: "other" },
        { ...localPrincipal, tenantId: "other" },
      ]) {
        expect(await store.enqueueSteering(actor, id, first)).toBeNull();
        expect(await store.eventPage(actor, id, -1)).toEqual([]);
      }
      const conflict = await send(id, { ...first, text: "changed" });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toEqual({ code: "KEY_CONFLICT" });
      expect((await send(id, second)).statusCode).toBe(200);
      expect(await store.pendingSteering(lease)).toEqual([]);
      expect(await store.markSteering(lease, first.id, "accepted")).toBe(false);
      await store.dispatch(lease, [
        { runtimeId: randomUUID(), endpoint: "http://localhost", capacity: 1, active: 0, target },
      ]);
      expect(await store.pendingSteering(lease)).toEqual([first, second]);
      const stale = { ...lease, fence: "0" };
      expect(await store.pendingSteering(stale)).toEqual([]);
      expect(await store.markSteering(stale, first.id, "accepted")).toBe(false);
      expect(await store.markSteering(lease, randomUUID(), "accepted")).toBe(false);
      expect(await store.markSteering(lease, first.id, "accepted")).toBe(true);
      expect(await store.pendingSteering(lease)).toEqual([second]);
      expect(await store.markSteering(lease, second.id, "applied")).toBe(true);
      expect(await store.markSteering(lease, second.id, "accepted")).toBe(true);
      expect(await store.markSteering(lease, first.id, "accepted")).toBe(true);
      expect(await store.pendingSteering(lease)).toEqual([]);
      await store.cancelRun(localPrincipal, id);
      expect(await store.markSteering(lease, first.id, "applied")).toBe(false);
      expect((await send(id, second)).json()).toMatchObject({ ...second, status: "applied" });
      const closed = await send(id, { ...first, id: randomUUID() });
      expect(closed.statusCode).toBe(409);
      expect(closed.json()).toEqual({ code: "RUN_CLOSED" });
      const events = await store.eventPage(localPrincipal, id, 0);
      expect(events.map((e) => e.type)).toEqual([
        "steering.updated",
        "steering.updated",
        "run.started",
        "steering.updated",
        "steering.updated",
        "run.finished",
      ]);
      const history = await app.inject(`/v1/sessions/${initial.sessionId}/runs`);
      const [saved] = run.array().parse(history.json());
      expect(saved.steering).toMatchObject([
        { ...first, status: "accepted" },
        { ...second, status: "applied" },
      ]);
      expect(events.slice(0, -1).reduce(applyRunEvent, initial).steering).toEqual(saved.steering);
      expect(events.at(-1)).toMatchObject({ run: saved });
      await expect.poll(() => notifications).toEqual([id, id]);
      const follow = await store.submit(
        localPrincipal,
        initial.sessionId,
        "continue",
        randomUUID(),
      );
      if (!follow || typeof follow === "string") throw new Error("Missing follow-up");
      const next = await store.claim(follow.data.id);
      if (!next) throw new Error("Missing next lease");
      const context = await store.loadInput(next);
      expect(context?.history?.turns[0].appliedSteering).toEqual([second.text]);
      expect(JSON.stringify(context?.history)).not.toContain(first.text);
      await store.cancelRun(localPrincipal, follow.data.id);
    } finally {
      await subscription.unlisten();
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
);
