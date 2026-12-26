import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyBaseLogger } from "fastify";
import type { NodeInfo } from "../../domain/scheduling.ts";
import { readDecision } from "../../infrastructure/postgres/approvals.ts";
import type { Lease } from "../../infrastructure/postgres/store.ts";
import { headers } from "../scheduling/registry.ts";

// Any API replica can record the decision. Only the lease holder delivers it.
export async function relayApproval(
  lease: Lease,
  node: NodeInfo,
  id: string,
  signal: AbortSignal,
  log: FastifyBaseLogger,
) {
  while (!signal.aborted) {
    try {
      const allow = await readDecision(lease, id);
      if (allow === undefined) return;
      if (typeof allow === "boolean") {
        const response = await fetch(`${node.endpoint}/approval`, {
          method: "POST",
          headers,
          redirect: "error",
          body: JSON.stringify({ runtimeId: node.runtimeId, runId: lease.id, id, allow }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        });
        await response.body?.cancel();
        if (response.status === 204 || response.status === 409) return;
      }
    } catch {
      if (!signal.aborted) log.warn("approval.delivery_deferred");
    }
    await sleep(500, undefined, { signal }).catch(() => {});
  }
}
