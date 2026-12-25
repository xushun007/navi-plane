import type { SteerInput } from "@navi/protocol/public";

// One inbox per live execution. Retries to the same runtime only acknowledge
// an existing ID, even if the delivery response was lost after consumption.
export class SteeringInbox implements AsyncIterable<SteerInput> {
  private readonly seen = new Map<string, string>();
  private readonly pending: SteerInput[] = [];
  private wake?: () => void;
  private closed = false;

  offer(input: SteerInput) {
    if (this.closed) return false;
    const previous = this.seen.get(input.id);
    if (previous !== undefined) return previous === input.text;
    this.seen.set(input.id, input.text);
    this.pending.push(input);
    this.wake?.();
    return true;
  }

  close() {
    this.closed = true;
    this.pending.length = 0;
    this.seen.clear();
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (!this.closed) {
      const item = this.pending.shift();
      if (item) yield item;
      else
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
    }
  }
}
