import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { taskMessage } from "../../apps/control-plane/src/infrastructure/postgres/task-message.ts";

it("preserves all user fields when stage and recovery guidance must be shortened", () => {
  const spec = {
    goal: "目".repeat(300),
    inputVersion: "版".repeat(120),
    deliverable: "交".repeat(150),
    criteria: "验".repeat(200),
    stages: ["准备", "检查", "交付"],
  };
  const instruction = "令".repeat(160);
  const text = taskMessage(
    { spec, stage: 2, count: 2, attempts: [] },
    { action: "run", revision: 2, instruction, continueFrom: randomUUID() },
  );
  for (const value of [
    spec.goal,
    spec.inputVersion,
    spec.deliverable,
    spec.criteria,
    instruction,
    "阶段 2/3",
    "仅本阶段",
    "核对已有成果与副作用",
  ])
    expect(text).toContain(value);
  expect(text.length).toBeLessThanOrEqual(1000);
});
