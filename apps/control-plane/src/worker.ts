import { setTimeout as wait } from "node:timers/promises";
import { execute } from "./execute.ts";
import { claim, reconcile } from "./store.ts";

export async function work(signal: AbortSignal) {
  const active = new Set<Promise<void>>();
  let nextCheck = 0;
  while (!signal.aborted) {
    try {
      if (performance.now() >= nextCheck) {
        await reconcile();
        nextCheck = performance.now() + 1000;
      }
      while (!signal.aborted && active.size < 4) {
        const lease = await claim();
        if (!lease) break;
        const task = execute(lease)
          .catch(() => console.error("Run persistence failed", lease.id))
          .finally(() => active.delete(task));
        active.add(task);
      }
    } catch {
      console.error("Run queue unavailable");
    }
    await wait(200, undefined, { signal }).catch(() => {});
  }
}
