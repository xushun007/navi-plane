import { expect, it } from "vitest";
import { respond } from "../../apps/agent-server/src/harness/fake/fake.ts";
import { prompt } from "../../packages/protocol/src/index.ts";

it("validates input", () => {
  expect(prompt.safeParse({ text: " " }).success).toBe(false);
  expect(prompt.safeParse({ text: "a".repeat(1001) }).success).toBe(false);
});
it("handles only bounded demo operations", () => {
  expect(respond("计算 24 × 7")).toBe("24 × 7 = 168");
  expect(respond("反转 A😀")).toBe("😀A");
  expect(respond("1+2+3")).toBe("收到你的消息：1+2+3");
});
