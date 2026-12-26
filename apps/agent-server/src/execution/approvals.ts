type Decision = "approved" | "denied" | "expired";
const pending = new Map<string, { runId: string; resolve: (decision: Decision) => void }>();

export function decide(runId: string, id: string, allow: boolean) {
  const item = pending.get(id);
  if (!item || item.runId !== runId) return false;
  item.resolve(allow ? "approved" : "denied");
  return true;
}

export function waitForDecision(runId: string, id: string, signal: AbortSignal) {
  return new Promise<Decision>((resolve) => {
    if (signal.aborted || pending.has(id)) return resolve("denied");
    const abort = () => finish("denied");
    const timer = setTimeout(() => finish("expired"), 120000);
    function finish(result: Decision) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, { runId, resolve: finish });
    signal.addEventListener("abort", abort, { once: true });
  });
}
