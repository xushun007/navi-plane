import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  type NodeInfo,
  selectRuntime,
  workspaceFailure,
} from "../../apps/control-plane/src/domain/scheduling.ts";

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

it("prefers readable snapshots even at higher load and never guesses after a timeout", () => {
  const node: NodeInfo = {
    runtimeId: randomUUID(),
    active: 0,
    capacity: 2,
    target: null,
    endpoint: "http://a",
  };
  const missing: NodeInfo = { ...node, workspaceState: "workspace_missing" };
  const ready: NodeInfo = { ...node, runtimeId: randomUUID(), active: 1, workspaceState: "ready" };
  const unknown: NodeInfo = { ...ready, workspaceState: "unknown" };
  expect(selectRuntime([missing, ready], new Map())).toBe(ready);
  expect(selectRuntime([missing, unknown], new Map())).toBeUndefined();
  expect(selectRuntime([missing, ready], new Map([[ready.runtimeId, 2]]))).toBeUndefined();
  for (const nodes of [[], [missing, ready], [missing, unknown], [node]]) {
    expect(workspaceFailure(nodes)).toBeUndefined();
  }
  expect(workspaceFailure([missing])).toBe("workspace_missing");
  expect(workspaceFailure([missing, { ...ready, workspaceState: "workspace_invalid" }])).toBe(
    "workspace_unavailable",
  );
});
