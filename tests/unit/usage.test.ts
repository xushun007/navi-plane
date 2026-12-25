import { expect, it, vi } from "vitest";
import { modelUsage, rates, summarize } from "../../apps/agent-server/src/harness/claude/usage.ts";
import { totalTokens } from "../../packages/protocol/src/index.ts";

it("separates cached tokens and only prices fully configured usage", () => {
  const counts = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50 };
  const usage = summarize(counts, rates('{"currency":"CNY","input":1,"output":2,"read":0.2}'));
  expect(totalTokens(usage)).toBe(170);
  expect(usage.cost?.amount).toBeCloseTo(0.00015, 7);
  expect(summarize(counts, rates('{"currency":"CNY","input":1,"output":2}')).cost).toBeNull();
});

it("counts each completed request once and keeps cache and output limits distinct", () => {
  const meter = modelUsage();
  meter.start("m1", { input_tokens: 11, output_tokens: 0, cache_read_input_tokens: 4 });
  meter.delta({ output_tokens: 3, cache_creation_input_tokens: 2 }, null);
  meter.delta({ input_tokens: null, output_tokens: 6 }, "max_tokens");
  const first = meter.stop();
  expect(meter.stop()).toBeUndefined();
  meter.start("m1", { input_tokens: 11, output_tokens: 0 });
  meter.delta({ output_tokens: 6 }, "max_tokens");
  expect(meter.stop()).toBeUndefined();
  meter.start("m2", { input_tokens: 11, output_tokens: 0 });
  meter.delta({ output_tokens: 1 }, "end_turn");
  expect(meter.stop()?.modelProgress).toEqual({
    calls: 2,
    input: 22,
    output: 7,
    read: 4,
    write: 2,
    limitHits: 1,
  });
  expect(first?.modelProgress).toEqual({
    calls: 1,
    input: 11,
    output: 6,
    read: 4,
    write: 2,
    limitHits: 1,
  });
});

it("omits missing, invalid and interrupted message usage", () => {
  const meter = modelUsage();
  meter.start("no-start-usage");
  meter.delta({ output_tokens: 3 }, "end_turn");
  expect(meter.stop()).toBeUndefined();
  meter.start("no-final-usage", { input_tokens: 11, output_tokens: 0 });
  meter.delta(undefined, "end_turn");
  expect(meter.stop()).toBeUndefined();
  meter.start("bad-count", { input_tokens: 11, output_tokens: 0 });
  meter.delta({ output_tokens: -1 }, "end_turn");
  expect(meter.stop()).toBeUndefined();
  meter.start("interrupted", { input_tokens: 11, output_tokens: 0 });
  meter.delta({ output_tokens: 7 }, "max_tokens");
  meter.start("valid", { input_tokens: 11, output_tokens: 0 });
  meter.delta({ output_tokens: 2 }, "end_turn");
  expect(meter.stop()?.modelProgress).toEqual({
    calls: 1,
    input: 11,
    output: 2,
    read: 0,
    write: 0,
    limitHits: 0,
  });
});

it("warns once without disclosing invalid pricing on registry reloads", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(rates("")).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(rates("private-value")).toBeUndefined();
    expect(rates('{"input":"private-value"}')).toBeUndefined();
    expect(warn.mock.calls).toEqual([["Invalid MODEL_PRICING. Cost estimation disabled."]]);
    expect(rates('{"currency":"USD","input":1,"output":2}')).toBeDefined();
  } finally {
    warn.mockRestore();
  }
});
