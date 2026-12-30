import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskEvent } from "../../packages/protocol/src/events.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "streams only committed Task transitions and resumes after the last processed event",
  async () => {
    const actor = { tenantId: randomUUID(), ownerId: "owner" };
    const password = randomUUID();
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", JSON.stringify([{ ...actor, username: "reader", password }]));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const headers = {
      authorization: `Basic ${Buffer.from(`reader:${password}`).toString("base64")}`,
    };
    const controller = new AbortController();
    try {
      const url = `${await app.listen({ host: "127.0.0.1", port: 0 })}/v1/tasks/events`;
      const connect = async (last?: number) => {
        const res = await fetch(`${url}?after=0`, {
          headers: last === undefined ? headers : { ...headers, "Last-Event-ID": String(last) },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        expect(res.status).toBe(200);
        if (!res.body) throw Error("missing stream");
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let pending = "";
        return {
          close: () => reader.cancel(),
          async next() {
            for (;;) {
              const split = pending.indexOf("\n\n");
              if (split < 0) {
                const { value, done } = await reader.read();
                if (done) throw Error("unexpected EOF");
                pending += value;
                continue;
              }
              const block = pending.slice(0, split);
              pending = pending.slice(split + 2);
              if (!block.startsWith("id: ")) continue;
              expect(block).not.toContain("private");
              const [id, data] = block.split("\n");
              const event = taskEvent.parse(JSON.parse(data.slice(6)));
              expect(id).toBe(`id: ${event.sequence}`);
              return event;
            }
          },
        };
      };
      for (const after of ["-1", "1", "x"])
        expect((await fetch(`${url}?after=${after}`, { headers })).status).toBe(400);
      const live = await connect();
      const spec = {
        goal: "private goal",
        criteria: "evidence",
        inputVersion: "v1",
        deliverable: "report",
      };
      for (const other of [
        { ...actor, ownerId: "other" },
        { ...actor, tenantId: randomUUID() },
      ])
        await store.createTask(other, randomUUID(), spec);
      const chat = await store.submit(actor, null, "private", randomUUID());
      if (!chat || typeof chat === "string") throw Error();
      await store.cancelRun(actor, chat.data.id);
      const key = randomUUID();
      const created = await store.createTask(actor, key, spec);
      if (!created || typeof created === "string") throw Error();
      const { id } = created;
      await store.createTask(actor, key, spec);
      expect(await live.next()).toMatchObject({ sequence: 1, type: "task.created", taskId: id });
      const start = async (revision: number) => {
        const action = { action: "run" as const, revision, instruction: "private" };
        const request = randomUUID();
        await store.changeTask(actor, id, request, action, null);
        await store.changeTask(actor, id, request, action, null);
        const runId = (await store.getTask(actor, id))?.attempts[0]?.id;
        const lease = runId && (await store.claim(runId));
        if (!lease) throw Error("missing lease");
        return lease;
      };
      const failed = await start(0);
      expect(await live.next()).toMatchObject({
        sequence: 2,
        type: "task.started",
        runId: failed.id,
      });
      await live.close();
      await store.finish(failed, "FAILED", "private failure");
      const retry = await start(1);
      await store.append(retry, "private answer", "delta");
      expect(await store.succeed(retry, null)).toBe(true);
      const replay = await connect(2);
      expect(await replay.next()).toMatchObject({
        sequence: 3,
        type: "task.blocked",
        runStatus: "FAILED",
        revision: 1,
      });
      expect(await replay.next()).toMatchObject({ sequence: 4, type: "task.started", revision: 2 });
      expect(await replay.next()).toMatchObject({
        sequence: 5,
        type: "task.review",
        revision: 2,
        runId: retry.id,
      });
      await store.changeTask(
        actor,
        id,
        randomUUID(),
        { action: "accept", revision: 2, runId: retry.id, note: "private note" },
        null,
      );
      expect(await replay.next()).toMatchObject({
        sequence: 6,
        type: "task.delivered",
        revision: 3,
        runId: retry.id,
      });
      expect(await (await fetch(`${url}/cursor`, { headers })).json()).toEqual({ sequence: 6 });
      // Concurrent writers cross the 64-event page boundary. Resume after
      // the last acknowledgement and verify every committed ID appears once.
      await replay.close();
      const batch = await Promise.all(
        Array.from({ length: 66 }, () => store.createTask(actor, randomUUID(), spec)),
      );
      const remaining = new Set(
        batch.map((item) => {
          if (!item || typeof item === "string") throw Error("creation failed");
          return item.id;
        }),
      );
      const pages = await connect(6);
      for (let i = 0; i < batch.length; i++) {
        const event = await pages.next();
        expect(event.sequence).toBe(i + 7);
        expect(remaining.delete(event.taskId)).toBe(true);
      }
      expect(remaining.size).toBe(0);
      // Leave this subscription active to exercise graceful shutdown.
    } finally {
      await app.close();
      controller.abort();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
