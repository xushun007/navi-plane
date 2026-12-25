import { expect, it } from "vitest";
import { rates, summarize } from "../../apps/agent-server/src/harness/claude/usage.ts";
import { totalTokens } from "../../packages/protocol/src/index.ts";

it("separates cached tokens and only prices fully configured usage", () => {
  const counts = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 };
  const usage = summarize(counts, rates('{"currency":"CNY","input":1,"output":2,"read":0.2}'));
  expect(totalTokens(usage)).toBe(170);
  expect(usage.cost?.amount).toBeCloseTo(0.00015, 7);
  expect(summarize(counts, rates('{"currency":"CNY","input":1,"output":2}')).cost).toBeNull();
});
