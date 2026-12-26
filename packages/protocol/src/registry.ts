import { z } from "zod";

const cursor = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[ -~]+$/);
export const registryQuery = z.strictObject({
  search: z
    .string()
    .trim()
    .min(3)
    .max(100)
    .regex(/^[\p{L}\p{N}_. /-]+$/u),
  cursor: cursor.optional(),
});
export const registryPage = z.strictObject({
  next: cursor.optional(),
  servers: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(255),
        version: z.string().max(128),
        description: z.string().max(600),
        endpoints: z.array(z.url({ protocol: /^https$/ })).max(8),
      }),
    )
    .max(10),
});
export type RegistryPage = z.infer<typeof registryPage>;
