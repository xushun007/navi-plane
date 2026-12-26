import type { FastifyBaseLogger } from "fastify";
import type { NodeInfo } from "../../domain/scheduling.ts";
import { type Lease, markSteering, pendingSteering } from "../../infrastructure/postgres/store.ts";
import { headers } from "../scheduling/registry.ts";

const deliveries = new Map<string, () => void>();

export function notifySteering(id: string) {
  deliveries.get(id)?.();
}

// Notifications carry no text. Only the current lease owner reads the queue,
// and only the originally dispatched runtime may receive it.
export function relaySteering(
  lease: Lease,
  node: NodeInfo,
  signal: AbortSignal,
  log: FastifyBaseLogger,
) {
  let dirty = false;
  let sending = false;
  async function flush() {
    if (sending || signal.aborted) return;
    sending = true;
    try {
      while (dirty && !signal.aborted) {
        dirty = false;
        const items = await pendingSteering(lease);
        for (const item of items) {
          if (signal.aborted) return;
          const response = await fetch(`${node.endpoint}/steer`, {
            method: "POST",
            headers,
            redirect: "error",
            body: JSON.stringify({ runId: lease.id, runtimeId: node.runtimeId, item }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
          });
          await response.body?.cancel();
          if (response.status !== 204) return;
          if (!(await markSteering(lease, item.id, "accepted"))) return;
        }
      }
    } catch {
      // A later lease renewal catches up after lost notifications or responses.
      // Do not fail or replay the model request on a steering transport error.
      if (!signal.aborted) log.warn("steering.delivery_deferred");
    } finally {
      sending = false;
    }
  }
  function wake() {
    dirty = true;
    void flush();
  }
  deliveries.set(lease.id, wake);
  signal.addEventListener(
    "abort",
    () => {
      if (deliveries.get(lease.id) === wake) deliveries.delete(lease.id);
    },
    { once: true },
  );
  wake();
}
