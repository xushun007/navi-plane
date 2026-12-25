import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { SteeringInbox } from "../../apps/agent-server/src/execution/steering.ts";
import { steerInput } from "../../packages/protocol/src/public.ts";

it("wakes only the receiving run, delivers in order, and never accepts conflicting replay", async () => {
  const inbox = new SteeringInbox();
  const iterator = inbox[Symbol.asyncIterator]();
  const waiting = iterator.next();
  const first = { id: randomUUID(), text: "first" };
  const second = { id: randomUUID(), text: "second" };
  expect(inbox.offer(first)).toBe(true);
  expect((await waiting).value).toEqual(first);
  expect(inbox.offer(first)).toBe(true);
  expect(inbox.offer({ ...first, text: "changed" })).toBe(false);
  expect(inbox.offer(second)).toBe(true);
  expect((await iterator.next()).value).toEqual(second);
  const last = iterator.next();
  inbox.close();
  expect((await last).done).toBe(true);
  expect(inbox.offer(second)).toBe(false);
});

it("rejects malformed text and extra properties at the steering boundary", () => {
  const id = randomUUID();
  for (const text of [" ", "x\0y", "\ud800", "a".repeat(1001)])
    expect(steerInput.safeParse({ id, text }).success).toBe(false);
  expect(steerInput.safeParse({ id, text: "x", runtimeId: id }).success).toBe(false);
});
