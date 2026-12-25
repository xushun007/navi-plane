import { z } from "zod";

const pricing = z.object({
  currency: z.enum(["USD", "CNY"]),
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  read: z.number().nonnegative().optional(),
  write: z.number().nonnegative().optional(),
});
let warnedAboutPricing = false;
export function rates(value?: string) {
  if (!value) return;
  try {
    return pricing.parse(JSON.parse(value));
  } catch {
    // Registry reloads on capability probes and requests. Never log raw configuration.
    if (!warnedAboutPricing) {
      console.warn("Invalid MODEL_PRICING. Cost estimation disabled.");
      warnedAboutPricing = true;
    }
    return undefined;
  }
}
const tokens = z.number().int().nonnegative();
const completedCounts = z.object({
  input_tokens: tokens,
  output_tokens: tokens,
  cache_read_input_tokens: tokens.nullish(),
  cache_creation_input_tokens: tokens.nullish(),
});

type Counts = z.infer<typeof completedCounts>;
type Delta = Omit<Counts, "input_tokens"> & { input_tokens?: number | null };

export function summarize(counts: Counts, price?: z.infer<typeof pricing>) {
  const { input_tokens: input, output_tokens: output } = counts;
  const read = counts.cache_read_input_tokens ?? 0;
  const write = counts.cache_creation_input_tokens ?? 0;
  const cost =
    price && (!read || price.read != null) && (!write || price.write != null)
      ? {
          currency: price.currency,
          amount:
            (input * price.input +
              output * price.output +
              read * (price.read ?? 0) +
              write * (price.write ?? 0)) /
            1e6,
        }
      : null;
  return { input, output, read, write, cost };
}

// Deltas are cumulative within one message. Only commit complete, metered messages;
// the SDK result remains authoritative for final run usage.
export function modelUsage(price?: z.infer<typeof pricing>) {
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
