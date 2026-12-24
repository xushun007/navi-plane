import { z } from "zod";

// Node schedules larger delays after 1 ms instead of waiting for the requested duration.
const duration = z.coerce.number().int().min(1).max(2_147_483_647);
const limits = z
  .object({
    RUN_IDLE_TIMEOUT_MS: duration.default(180000),
    RUN_TOTAL_TIMEOUT_MS: duration.default(1800000),
  })
  .parse(process.env);

export class RunTimeout extends Error {
  constructor(
    readonly timeout: "idle" | "total",
    readonly timeoutMs: number,
  ) {
    super(`Run ${timeout} timeout`);
  }
}

export function watchExecution(controller: AbortController) {
  const { signal } = controller;
  signal.throwIfAborted();
  const total = setTimeout(
    () => controller.abort(new RunTimeout("total", limits.RUN_TOTAL_TIMEOUT_MS)),
    limits.RUN_TOTAL_TIMEOUT_MS,
  );
  const idle = setTimeout(
    () => controller.abort(new RunTimeout("idle", limits.RUN_IDLE_TIMEOUT_MS)),
    limits.RUN_IDLE_TIMEOUT_MS,
  );
  function stop() {
    clearTimeout(idle);
    clearTimeout(total);
    signal.removeEventListener("abort", stop);
  }
  signal.addEventListener("abort", stop, { once: true });
  return {
    stop,
    onEvent() {
      // The decoder may still have complete events buffered after fetch was aborted.
      signal.throwIfAborted();
      idle.refresh();
    },
  };
}
