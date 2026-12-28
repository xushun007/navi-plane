import { type Counts, completedCounts, type rates, summarize } from "../usage.ts";

export { rates, summarize } from "../usage.ts";

type Delta = Omit<Counts, "input_tokens"> & { input_tokens?: number | null };
// Deltas are cumulative within one message. Only commit complete, metered messages;
// the SDK result remains authoritative for final run usage.
export function modelUsage(price?: ReturnType<typeof rates>) {
  const seen = new Set<string>();
  let totals = { calls: 0, input: 0, output: 0, read: 0, write: 0, limitHits: 0 };
  let current: { id: string; start?: Counts; final?: Counts; limited: boolean } | undefined;
  return {
    start(id: string, start?: Counts) {
      current = seen.has(id) ? undefined : { id, start, limited: false };
    },
    delta(usage: Delta | undefined, stopReason: string | null) {
      if (!current) return;
      current.limited ||= stopReason === "max_tokens";
      if (!usage || !current.start) return;
      const previous = current.final ?? current.start;
      current.final = {
        input_tokens: usage.input_tokens ?? previous.input_tokens,
        output_tokens: usage.output_tokens,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? previous.cache_read_input_tokens,
        cache_creation_input_tokens:
          usage.cache_creation_input_tokens ?? previous.cache_creation_input_tokens,
      };
    },
    stop() {
      const message = current;
      current = undefined;
      if (!message?.final) return;
      const result = completedCounts.safeParse(message.final);
      if (!result.success) return;
      if (message.id) seen.add(message.id);
      const usage = summarize(result.data, price);
      totals = {
        calls: totals.calls + 1,
        input: totals.input + usage.input,
        output: totals.output + usage.output,
        read: totals.read + usage.read,
        write: totals.write + usage.write,
        limitHits: totals.limitHits + Number(message.limited),
      };
      return { usage, modelProgress: totals };
    },
  };
}
