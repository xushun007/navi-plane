import { randomUUID } from "node:crypto";
import { applyRunEvent, runEvent } from "@navi/protocol/events";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { installIdentity } from "../../http/identity.ts";
import { createLocalIdentity } from "../../identity/local.ts";
import { localPrincipal } from "../../identity/provider.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "replays committed events across subscriptions, restart and page boundaries",
  async () => {
    const db = process.env.NAVI_TEST_DATABASE_URL;
    if (!db) throw new Error("Use a test database");
    vi.stubEnv("DATABASE_URL", db);
    vi.stubEnv("NAVI_USERS", "");
    const writer = await import("../../storage.ts");
    const { eventCursor } = await import("./events.ts");
    const session = await writer.createSession(localPrincipal, null);
    const submission = await writer.submit(localPrincipal, session.id, "hello", randomUUID());
    if (!submission || typeof submission === "string") throw new Error("No submission");
    const initial = submission.data;
    const id = initial.id;
    const lease = await writer.claim(id);
    if (!lease) throw new Error("Missing lease");
    async function open() {
      vi.resetModules();
      const store = await import("../../storage.ts");
      const { registerEvents } = await import("../../http/events.ts");
      const app = Fastify();
      installIdentity(app, createLocalIdentity());
      await registerEvents(app);
      const base = await app.listen({ host: "127.0.0.1", port: 0 });
      return {
        url: `${base}/v1/runs/${id}/events?after=0`,
        close: async () => {
          await app.close();
          await store.closeStore();
        },
      };
    }
    let listener = await open();
    const signal = AbortSignal.timeout(8000);
    try {
      const current = await writer.getRun(localPrincipal, id);
      expect(await eventCursor(localPrincipal, id)).toEqual({
        sequence: current?.sequence,
        status: "RUNNING",
      });
      expect(await eventCursor({ ...localPrincipal, ownerId: randomUUID() }, id)).toBeUndefined();
      expect(await eventCursor({ ...localPrincipal, tenantId: randomUUID() }, id)).toBeUndefined();
      const first = await fetch(listener.url, { signal });
      const reader = first.body?.getReader();
      if (!reader) throw new Error("Missing stream");
      await writer.dispatch(lease, [
        {
          runtimeId: randomUUID(),
          endpoint: "http://localhost",
          capacity: 1,
          active: 0,
          target: null,
        },
      ]);
      let data = "";
      while (!data.includes("run.started")) {
        const packet = await reader.read();
        if (packet.done) throw new Error("Missing dispatch");
        data += new TextDecoder().decode(packet.value);
      }
      await reader.cancel();
      await listener.close();
      expect((await writer.getRun(localPrincipal, id))?.status).toBe("RUNNING");
      const plan = [{ title: "检查输入", status: "in_progress" as const }];
      expect(await writer.updatePlan(lease, plan)).toBe(true);
      expect(await writer.updatePlan(lease, plan)).toBe(true);
      await writer.markThinking(lease, null);
      await writer.append(lease, "思考", "thinking.delta");
      await writer.markThinking(lease, 42);
      await writer.updateSteps(lease, [{ tool: "save", id: randomUUID(), status: "success" }]);
      for (let i = 0; i < 70; i++) await writer.append(lease, "🙂中", "delta");
      listener = await open();
      const resume = await fetch(listener.url, { headers: { "Last-Event-ID": "1" }, signal });
      await writer.append(lease, "完成", "delta");
      await writer.succeed(lease, null);
      const text = await resume.text();
      const frames = text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => runEvent.parse(JSON.parse(line.slice(6))));
      const final = await writer.getRun(localPrincipal, id);
      expect(frames.map((f) => f.sequence)).toEqual(Array.from({ length: 77 }, (_, i) => i + 2));
      expect(frames.filter((f) => f.type === "plan.updated")).toEqual([
        { type: "plan.updated", sequence: 2, runId: id, plan },
      ]);
      expect(final?.plan).toEqual(plan);
      expect(frames.at(-1)).toMatchObject({ type: "run.finished", run: final });
      expect(frames.slice(0, -1).reduce(applyRunEvent, { ...initial, sequence: 1 })).toMatchObject({
        plan,
        answer: `${"🙂中".repeat(70)}完成`,
        thinking: { durationMs: 42, text: "思考" },
      });
      expect(text).not.toMatch(/request_key|lease_until|fence/);
      expect(
        (await fetch(listener.url, { headers: { "Last-Event-ID": "78" }, signal })).status,
      ).toBe(204);
    } finally {
      await writer.cancelRun(localPrincipal, id);
      await listener.close();
      await writer.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
