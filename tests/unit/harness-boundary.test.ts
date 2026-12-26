import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createRunner } from "../../apps/agent-server/src/execution/runner.ts";
import type { Harness } from "../../apps/agent-server/src/harness/registry.ts";
import { agentEvent } from "../../packages/protocol/src/internal.ts";

const input = {
  sessionId: randomUUID(),
  text: "review",
  target: null,
  workspaceVersion: null,
  harnessState: null,
  files: [{ name: "sample.txt", data: "YWJj" }],
};

it("accepts a replacement adapter without coupling extraction to a specific SDK", async () => {
  const controller = new AbortController();
  const observer = {};
  async function* steer() {
    yield { id: randomUUID(), text: "follow" };
  }
  const steering = steer();
  const adapter: Harness = async function* (ctx) {
    expect(ctx.controller).toBe(controller);
    expect(ctx.documents[0].text).toBe("abc");
    expect(ctx.observer).toBe(observer);
    expect(ctx.steering).toBe(steering);
    yield { type: "delta", text: "received" };
    yield { type: "done", publication: null };
  };
  const resolve = vi.fn(() => adapter);
  const events = [];
  for await (const event of createRunner(resolve)(input, controller, observer, steering))
    events.push(agentEvent.parse(event));
  expect(resolve).toHaveBeenCalledExactlyOnceWith(input);
  expect(events.map((e) => e.type)).toEqual(["step", "step", "delta", "done"]);
});

it("does not parse attachments or silently fall back when no adapter matches", async () => {
  const execute = createRunner(() => undefined);
  const events = [];
  for await (const event of execute(input, new AbortController())) events.push(event);
  expect(events).toEqual([{ type: "error", reason: "unavailable" }]);
});

it("checks cancellation before resolving credentials", async () => {
  const controller = new AbortController();
  controller.abort();
  const resolve = vi.fn(() => undefined);
  await expect(createRunner(resolve)(input, controller).next()).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(resolve).not.toHaveBeenCalled();
});
