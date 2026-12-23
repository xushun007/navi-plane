import { z } from "zod";

const pricing = z.object({
  currency: z.enum(["USD", "CNY"]),
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  read: z.number().nonnegative().optional(),
  write: z.number().nonnegative().optional(),
});
export function rates(value?: string) {
  if (!value) return;
  try {
    return pricing.parse(JSON.parse(value));
  } catch {
    return undefined;
  }
}
interface Counts {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}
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
