import { z } from "zod";
export const timing = z.object({ durationMs: z.number().int().nonnegative().nullable() });
export const count = z.number().int().nonnegative();
