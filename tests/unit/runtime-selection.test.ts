import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { selectRuntime } from "../../apps/control-plane/src/domain/scheduling.ts";

it("uses the higher reported load and preserves registry rotation on ties", () => {
  const a = { runtimeId: randomUUID(), active: 0, capacity: 2, target: null, endpoint: "http://a" };
  const b = { ...a, runtimeId: randomUUID(), active: 2, capacity: 4, endpoint: "http://b" };
  const load = new Map([[a.runtimeId, 1]]);
  expect(selectRuntime([], load)).toBeUndefined();
  expect(selectRuntime([a, b], load)).toBe(a);
  expect(selectRuntime([b, a], load)).toBe(b);
  load.set(a.runtimeId, 2);
  expect(selectRuntime([a, b], load)).toBe(b);
  expect(selectRuntime([a, { ...b, active: 4 }], load)).toBeUndefined();
  expect(selectRuntime([a, b], new Map())).toBe(a);
});
