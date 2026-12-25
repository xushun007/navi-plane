import { RunTimeout } from "./run-timeouts.ts";

type Field = "delta" | "thinking.delta";
const windowMs = 50;
const windowBytes = 4096;

// One execution owns one buffer. Only the timer can start a write between
// input events; feed() awaits it before accepting more data or changing fields.
export function deltaBatch(
  controller: AbortController,
  write: (text: string, field: Field) => Promise<boolean>,
) {
  let field: Field | undefined;
  let text = "";
  let bytes = 0;
  let until = 0;
  let timer: NodeJS.Timeout | undefined;
  let writing: Promise<void> | undefined;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const { aborted, reason } = controller.signal;
    // Timeouts may preserve already received text. Cancellation and revoked
    // leases never start another append. SQL fences any write already in flight.
    if (field && text && (!aborted || reason instanceof RunTimeout)) {
      // Keep failures observable even when the model stops sending events.
      writing = write(text, field)
        .then((owned) => {
          if (!owned) controller.abort();
        })
        .catch((err: unknown) => controller.abort(err));
    }
    bytes = 0;
    text = "";
    return writing;
  }

  async function feed(next: Field, chunk: string) {
    const first = next !== field;
    if (first) await flush();
    else if (writing) await writing;
    controller.signal.throwIfAborted();
    field = next;
    text += chunk;
    bytes += Buffer.byteLength(chunk);
    if (first || bytes >= windowBytes || (timer && performance.now() >= until)) {
      await flush();
      controller.signal.throwIfAborted();
    } else if (!timer) {
      until = performance.now() + windowMs;
      timer = setTimeout(flush, windowMs);
    }
  }

  function boundary() {
    const pending = flush();
    field = undefined;
    return pending;
  }
  return { feed, boundary };
}
