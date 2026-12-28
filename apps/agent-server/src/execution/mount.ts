import { randomUUID } from "node:crypto";
import type { AgentEvent, Execution } from "@navi/protocol/internal";

// One permit per execution. The controller must commit the writer before
// replying. A lost reply never allows an unrecorded mount.
const pending = new Map<
  string,
  { id: string; request: () => Promise<void>; grant: () => boolean }
>();

export function grantMount(runId: string, id: string) {
  const gate = pending.get(runId);
  return gate?.id === id && gate.grant();
}

export async function requestMount(runId?: string) {
  const gate = runId && pending.get(runId);
  if (!gate) throw Error("Missing mount authorization");
  await gate.request();
}

export async function* guardedEvents(
  input: Execution,
  stream: AsyncGenerator<AgentEvent>,
  signal: AbortSignal,
): AsyncGenerator<AgentEvent> {
  if (input.target?.cloud?.storage !== "agenticfs") return yield* stream;
  const { runId } = input;
  if (!runId || pending.has(runId)) throw Error("Invalid mount request");
  const id = randomUUID();
  let requested = false;
  let granted = false;
  let wake: (() => void) | undefined;
  let release: (() => void) | undefined;
  const gate = {
    id,
    async request() {
      signal.throwIfAborted();
      if (granted) return;
      if (requested) throw Error("Mount already requested");
      requested = true;
      wake?.();
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(Error("Mount cancelled"));
        signal.addEventListener("abort", abort, { once: true });
        release = () => {
          signal.removeEventListener("abort", abort);
          if (granted) resolve();
          else abort();
        };
      });
      signal.throwIfAborted();
    },
    grant() {
      if (!release || signal.aborted || granted) return false;
      granted = true;
      release();
      return true;
    },
  };
  pending.set(runId, gate);
  try {
    let announced = false;
    for (;;) {
      const next = stream.next();
      if (!announced) {
        const event = await Promise.race([
          next,
          new Promise<null>((resolve) => {
            wake = () => resolve(null);
            if (requested) wake();
          }),
        ]);
        wake = undefined;
        if (event === null) {
          announced = true;
          yield { type: "mount.request", id };
        } else {
          if (event.done) return;
          yield event.value;
          continue;
        }
      }
      const item = await next;
      if (item.done) return;
      yield item.value;
    }
  } finally {
    pending.delete(runId);
    release?.();
    await stream.return(undefined);
  }
}
