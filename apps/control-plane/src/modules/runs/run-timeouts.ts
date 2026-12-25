import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { z } from "zod";

// Node schedules larger delays after 1 ms instead of waiting for the requested duration.
const duration = z.coerce.number().int().min(1).max(2_147_483_647);
function readLimits() {
  let file: NodeJS.ProcessEnv = {};
  if (
    process.env.RUN_IDLE_TIMEOUT_MS === undefined ||
    process.env.RUN_TOTAL_TIMEOUT_MS === undefined
  ) {
    try {
      file = parseEnv(readFileSync(new URL("../../../../../.env", import.meta.url), "utf8"));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }
  return {
    RUN_IDLE_TIMEOUT_MS: process.env.RUN_IDLE_TIMEOUT_MS ?? file.RUN_IDLE_TIMEOUT_MS,
    RUN_TOTAL_TIMEOUT_MS: process.env.RUN_TOTAL_TIMEOUT_MS ?? file.RUN_TOTAL_TIMEOUT_MS,
  };
}
const limits = z
  .object({
    RUN_IDLE_TIMEOUT_MS: duration.default(300000),
    RUN_TOTAL_TIMEOUT_MS: z.union([z.literal("0").transform(() => 0), duration]).default(0),
  })
  .parse(readLimits());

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
  const total =
    limits.RUN_TOTAL_TIMEOUT_MS === 0
      ? undefined
      : setTimeout(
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
