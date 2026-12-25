import { expect, it } from "vitest";
import {
  fields,
  type Option,
  preferred,
  targets,
} from "../../apps/web/src/features/chat/targets.ts";
import { matchesTarget } from "../../packages/protocol/src/public.ts";

const base = { ref: "a".repeat(64), model: "first" };
const cloud = { ...base, ref: "b".repeat(64), sandbox: true, cloud: { allowInternet: false } };
const limited = {
  ...cloud,
  ref: "c".repeat(64),
  cloud: { allowInternet: false, allowedDomains: ["example.com"] },
};

it("chooses a registered configuration and applies dependent settings in order", () => {
  const second = { ...limited, ref: "d".repeat(64), model: "second" };
  const another = { ...base, ref: "e".repeat(64), harness: "test-engine" };
  const all = targets({ target: limited, defaults: [limited, cloud, base, second, another] });
  expect(preferred(all)).toEqual(base);
  expect(preferred([])).toBeUndefined();
  const choose = (current: Option, label: string, value: string) =>
    fields(all, current)
      .find((f) => f.label === label)
      ?.select(value);
  expect(choose(base, "沙箱", "云端 Linux")).toEqual(cloud);
  expect(choose(base, "网络策略", "限定联网")).toBeUndefined();
  expect(choose(cloud, "网络策略", "限定联网")).toEqual(limited);
  expect(choose(limited, "模型", "second")).toEqual(second);
  expect(choose(second, "Harness", "test-engine")).toEqual(another);
  expect(matchesTarget(base, { ...base, harness: "Claude Agent SDK" })).toBe(true);
  expect(matchesTarget(base, { ...base, harness: "test-engine" })).toBe(false);
});
