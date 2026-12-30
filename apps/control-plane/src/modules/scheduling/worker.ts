import { setTimeout as wait } from "node:timers/promises";
import type { Identity } from "@navi/protocol/public";
import type { FastifyBaseLogger } from "fastify";
import { claim, reconcile, tickTask } from "../../storage.ts";
import { execute } from "../runs/execute.ts";
import { sweepSandboxes } from "../sandboxes/lifecycle.ts";

// Each lane holds at most one transaction. A blocked Session cannot stall
// the other lane or accumulate a backlog of pending promises on later ticks.
export function taskScheduler(
  signal: AbortSignal,
  enabled: (actor: Identity) => boolean,
  failed: () => void,
) {
  const active = new Set<Promise<void>>();
  async function drain() {
    for (let i = 0; i < 6 && !signal.aborted; i++) {
      if (!(await tickTask(enabled))) break;
    }
  }
  return {
    poll() {
      while (!signal.aborted && active.size < 2) {
        const lane = drain()
          .catch(failed)
          .finally(() => active.delete(lane));
        active.add(lane);
      }
    },
    idle: () => Promise.all(active),
  };
}

export async function work(
  signal: AbortSignal,
  log: FastifyBaseLogger,
  enabled: (actor: Identity) => boolean,
) {
  const active = new Set<Promise<void>>();
  let nextCheck = 0;
  const tasks = taskScheduler(signal, enabled, () => log.error("tasks.tick_failed"));
  let nextSweep = 0;
  while (!signal.aborted) {
    try {
      if (performance.now() >= nextSweep) {
        nextSweep = Number.POSITIVE_INFINITY;
        void sweepSandboxes()
          .then((failed) => {
            if (failed) log.warn({ failed }, "sandbox.sweep_incomplete");
          })
          .catch(() => log.warn("sandbox.sweep_failed"))
          .finally(() => {
            nextSweep = performance.now() + 30000;
          });
      }
      if (performance.now() >= nextCheck) {
        for (const run of await reconcile())
          log.warn(run, run.dispatched ? "run.lease_expired" : "run.queue_expired");
        nextCheck = performance.now() + 1000;
        tasks.poll();
      }
      while (!signal.aborted && active.size < 4) {
        const lease = await claim();
        if (!lease) break;
        const task = execute(lease, log, enabled)
          .catch((err) => log.error({ err, runId: lease.id }, "run.persistence_failed"))
          .finally(() => active.delete(task));
        active.add(task);
      }
    } catch (err) {
      log.error({ err }, "queue.unavailable");
    }
    await wait(200, undefined, { signal }).catch(() => {});
  }
  await tasks.idle();
}
