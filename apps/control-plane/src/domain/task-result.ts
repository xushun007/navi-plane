import type { TaskSpec, taskResult } from "@navi/protocol/public";
import { z } from "zod";

export function checkResult(
  runId: string,
  schema: NonNullable<TaskSpec["resultSchema"]>,
  answer: string | null,
): z.infer<typeof taskResult> {
  if (answer === null) return { runId, status: "invalid", reason: "TOO_LARGE" };
  let value: unknown;
  try {
    value = JSON.parse(answer);
  } catch {
    return { runId, status: "invalid", reason: "INVALID_JSON" };
  }
  const checked = z.fromJSONSchema(schema).safeParse(value);
  if (!checked.success) return { runId, status: "invalid", reason: "SCHEMA_MISMATCH" };
  return { runId, status: "valid", value: z.record(z.string(), z.json()).parse(checked.data) };
}
