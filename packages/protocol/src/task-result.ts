import { z } from "zod";

// A bounded JSON Schema subset. No references, patterns or executable extensions.
const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
  .refine((k) => !(k in Object.prototype) && k !== "prototype");
const scalar = z.union([
  z.strictObject({ type: z.enum(["number", "integer", "boolean"]) }),
  z.strictObject({
    type: z.literal("string"),
    enum: z.array(z.string().min(1).max(60)).min(1).max(16).optional(),
  }),
]);
function objectOf<T extends z.ZodType>(field: T) {
  return z
    .strictObject({
      type: z.literal("object"),
      properties: z.record(key, field),
      required: z.array(key).min(1).max(16),
      additionalProperties: z.literal(false),
    })
    .refine(
      (s) =>
        new Set(s.required).size === s.required.length &&
        s.required.every((k) => Object.hasOwn(s.properties, k)),
    );
}
export const resultSchema = objectOf(
  z.union([
    scalar,
    z.strictObject({ type: z.literal("array"), items: z.union([scalar, objectOf(scalar)]) }),
  ]),
);
export const taskResult = z.discriminatedUnion("status", [
  z.object({
    runId: z.uuid(),
    status: z.literal("invalid"),
    reason: z.enum(["TOO_LARGE", "INVALID_JSON", "SCHEMA_MISMATCH"]),
  }),
  z.object({ runId: z.uuid(), status: z.literal("valid"), value: z.record(z.string(), z.json()) }),
]);
