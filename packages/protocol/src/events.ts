import { z } from "zod";
import { count, timing } from "./common.ts";
import { type Run, run } from "./public.ts";

const envelope = z.object({ runId: z.uuid(), sequence: count });
export const runEvent = z.discriminatedUnion("type", [
  envelope.extend({ type: z.enum(["run.created", "run.snapshot", "run.finished"]), run }),
  envelope.extend({ type: z.literal("run.started"), runtimeId: z.uuid() }),
  envelope.extend({ type: z.enum(["message.delta", "thinking.delta"]), text: z.string() }),
  envelope.extend({
    type: z.literal("thinking.timing"),
    durationMs: timing.shape.durationMs,
  }),
  envelope.extend({ type: z.literal("steering.updated"), steering: run.shape.steering }),
  envelope.extend({ type: z.literal("plan.updated"), plan: run.shape.plan }),
  envelope.extend({ type: z.literal("tool.updated"), steps: run.shape.steps }),
]);
export type RunEvent = z.infer<typeof runEvent>;

export function applyRunEvent(current: Run, event: RunEvent): Run {
  if (event.runId !== current.id) throw new Error("Wrong run");
  if (event.sequence <= current.sequence) return current;
  if ("run" in event) {
    if (
      event.run.id !== current.id ||
      event.run.sequence !== event.sequence ||
      event.run.sessionId !== current.sessionId
    )
      throw new Error("Invalid snapshot");
    return event.run;
  }
  if (event.sequence !== current.sequence + 1) throw new Error("Run event gap");
  const next = { ...current, sequence: event.sequence };
  switch (event.type) {
    case "run.started":
      return { ...next, runtimeId: event.runtimeId };
    case "message.delta":
      return { ...next, answer: current.answer + event.text };
    case "thinking.timing":
      return {
        ...next,
        thinking: { text: current.thinking?.text ?? "", durationMs: event.durationMs },
      };
    case "thinking.delta":
      return {
        ...next,
        thinking: {
          text: (current.thinking?.text ?? "") + event.text,
          durationMs: current.thinking?.durationMs ?? null,
        },
      };
    case "steering.updated":
      return { ...next, steering: event.steering };
    case "plan.updated":
      return { ...next, plan: event.plan };
    case "tool.updated":
      return { ...next, steps: event.steps };
  }
}

export const taskEvent = z.object({
  sequence: z.number().int().positive(),
  taskId: z.uuid(),
  revision: count,
  stage: z.number().int().positive(),
  type: z.enum([
    "task.created",
    "task.started",
    "task.blocked",
    "task.checking",
    "task.review",
    "task.advanced",
    "task.delivered",
    "task.changes_requested",
    "task.cancelled",
    "task.advice_started",
    "task.advice_finished",
    "task.updated",
  ]),
  runId: z.uuid().nullable(),
  runStatus: run.shape.status.nullable(),
  createdAt: z.iso.datetime(),
});
export type TaskEvent = z.infer<typeof taskEvent>;
