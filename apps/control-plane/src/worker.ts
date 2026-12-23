import { setTimeout as wait } from "node:timers/promises";
import { reconcile } from "./store.ts";

export async function work(signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      await reconcile();
    } catch {
      console.error("Run reconciliation failed");
    }
    await wait(1000, undefined, { signal }).catch(() => {});
  }
}
