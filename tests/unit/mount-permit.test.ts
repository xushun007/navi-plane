import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  grantMount,
  guardedEvents,
  requestMount,
} from "../../apps/agent-server/src/execution/mount.ts";
import type { AgentEvent } from "../../packages/protocol/src/internal.ts";

for (const cancel of [false, true])
  it(`blocks persistent mount until the matching permit, cancel=${cancel}`, async () => {
    const runId = randomUUID();
    const controller = new AbortController();
    const create = vi.fn();
    async function* stream(): AsyncGenerator<AgentEvent> {
      yield { type: "delta", text: "start" };
      await Promise.resolve();
      await requestMount(runId);
      create();
      await requestMount(runId);
      yield { type: "delta", text: "ready" };
    }
    const events = guardedEvents(
      {
        runId,
        sessionId: randomUUID(),
        target: {
          model: "test",
          ref: "c".repeat(64),
          sandbox: true,
          cloud: { storage: "agenticfs", allowInternet: false },
        },
        text: "hi",
        workspaceVersion: null,
        harnessState: null,
      },
      stream(),
      controller.signal,
    );
    expect((await events.next()).value).toMatchObject({ text: "start" });
    const item = (await events.next()).value;
    if (item?.type !== "mount.request") throw Error("no mount request");
    expect(create).not.toHaveBeenCalled();
    expect(grantMount(randomUUID(), item.id)).toBe(false);
    expect(grantMount(runId, randomUUID())).toBe(false);
    if (cancel) {
      controller.abort();
      await expect(events.next()).rejects.toThrow();
      expect(create).not.toHaveBeenCalled();
    } else {
      expect(grantMount(runId, item.id)).toBe(true);
      expect((await events.next()).value).toMatchObject({ text: "ready" });
      expect(create).toHaveBeenCalledTimes(1);
      expect((await events.next()).done).toBe(true);
    }
    expect(grantMount(runId, item.id)).toBe(false);
    await expect(requestMount(runId)).rejects.toThrow();
  });
