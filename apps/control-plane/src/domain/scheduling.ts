import type { RuntimeHealth, WorkspaceProbeState } from "@navi/protocol/internal";

export const leaseDurationMs = 15_000;

export type NodeInfo = Omit<RuntimeHealth, "executionProtocol"> & {
  endpoint: string;
  workspaceState?: WorkspaceProbeState | "unknown";
};

// Ties preserve the registry's rotation order. Either source can report a full node.
export function selectRuntime(nodes: readonly NodeInfo[], reserved: ReadonlyMap<string, number>) {
  let selected: NodeInfo | undefined;
  let best = 1;
  for (const node of nodes) {
    if (node.workspaceState && node.workspaceState !== "ready") continue;
    const ratio = Math.max(node.active, reserved.get(node.runtimeId) ?? 0) / node.capacity;
    if (ratio < best) {
      best = ratio;
      selected = node;
    }
  }
  return selected;
}

// A busy readable node or an inconclusive probe must leave the run queued.
// Only definitive errors from every eligible runtime can terminate it here.
export function workspaceFailure(nodes: readonly NodeInfo[]) {
  const states = new Set(nodes.map((node) => node.workspaceState));
  if (!states.size || states.has(undefined) || states.has("ready") || states.has("unknown")) return;
  return states.size === 1 ? nodes[0].workspaceState : "workspace_unavailable";
}
