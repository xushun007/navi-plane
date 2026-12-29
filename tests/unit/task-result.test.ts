import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { checkResult } from "../../apps/control-plane/src/domain/task-result.ts";
import { resultSchema, taskSpec } from "../../packages/protocol/src/public.ts";

const shape = {
  type: "object",
  properties: { state: { type: "string", enum: ["ok", "fail"] } },
  additionalProperties: false,
  required: ["state"],
};
it("bounds output contracts and forbids unsupported keywords", () => {
  const spec = {
    goal: "g",
    criteria: "c",
    inputVersion: "v",
    deliverable: "d",
    resultSchema: shape,
  };
  expect(taskSpec.safeParse(spec).success).toBe(true);
  for (const change of [
    { $ref: "https://invalid.test" },
    { required: ["unknown"] },
    { additionalProperties: true },
    { properties: { state: { type: "string", pattern: ".*" } } },
    { properties: { constructor: { type: "string" } }, required: ["constructor"] },
  ]) {
    expect(taskSpec.safeParse({ ...spec, resultSchema: { ...shape, ...change } }).success).toBe(
      false,
    );
  }
  expect(
    taskSpec.safeParse({
      ...spec,
      goal: "x".repeat(300),
      criteria: "c".repeat(200),
      deliverable: "d".repeat(150),
    }).success,
  ).toBe(false);
});
it("rejects malformed, oversized, incomplete or extended answers", () => {
  const validate = (v: string | null) => checkResult(randomUUID(), resultSchema.parse(shape), v);
  expect(validate(null)).toMatchObject({ reason: "TOO_LARGE" });
  expect(validate("not JSON")).toMatchObject({ reason: "INVALID_JSON" });
  for (const v of [{}, { state: "other" }, { state: "ok", extra: 1 }, []])
    expect(validate(JSON.stringify(v))).toMatchObject({ reason: "SCHEMA_MISMATCH" });
});
