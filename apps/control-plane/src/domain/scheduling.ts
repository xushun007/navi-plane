import type { RuntimeHealth } from "@navi/protocol/internal";

export type NodeInfo = Omit<RuntimeHealth, "executionProtocol"> & { endpoint: string };

// Ties preserve the registry's rotation order. Either source can report a full node.
export function selectRuntime(nodes: readonly NodeInfo[], reserved: ReadonlyMap<string, number>) {
  let selected: NodeInfo | undefined;
  let best = 1;
  for (const node of nodes) {
    const ratio = Math.max(node.active, reserved.get(node.runtimeId) ?? 0) / node.capacity;
    if (ratio < best) {
      best = ratio;
      selected = node;
    }
  }
  return selected;
}
