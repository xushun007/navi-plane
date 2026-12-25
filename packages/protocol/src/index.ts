import { artifact, artifactRef, fileInfo, fileName, step, uploads } from "./files.ts";

export * from "./files.ts";

import { z } from "zod";
export const identity = z.object({
  tenantId: z.string().min(1),
  ownerId: z.string().min(1),
});
export type Identity = z.infer<typeof identity>;
export const prompt = z.object({
  files: uploads.optional(),
  text: z.string().trim().min(1).max(1000),
});
export const agentProfile = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(240),
  tools: z
    .array(z.enum(["save_file", "bash"]))
    .max(2)
    .refine((items) => new Set(items).size === items.length),
});
const modelTarget = z.object({
  sandbox: z.boolean().optional(),
  model: z.string().min(1),
  ref: z.string().length(64),
});
export const target = modelTarget.extend({ agent: agentProfile.optional() }).nullable();
const agentTarget = modelTarget.extend({ agent: agentProfile });
export type AgentTarget = z.infer<typeof agentTarget>;
export type Target = z.infer<typeof target>;
export const session = z.object({ id: z.uuid(), title: z.string(), target });
const timing = z.object({ durationMs: z.number().int().nonnegative().nullable() });
const count = z.number().int().nonnegative();
export const usage = z.object({
  input: count,
  output: count,
  read: count,
  write: count,
  cost: z.object({ currency: z.enum(["USD", "CNY"]), amount: z.number().nonnegative() }).nullable(),
});
export type Usage = z.infer<typeof usage>;
export const feedback = z.enum(["up", "down"]).nullable();
export const totalTokens = (value: Usage) => value.input + value.output + value.read + value.write;
export const traceRef = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  project: z.string().regex(/^[0-9a-f]{64}$/),
});
export const traceLink = z.object({ url: z.url({ protocol: /^https?$/ }) });
// Only counts and the recovery method can leave the Agent. No prompt or SDK path.
export const contextReport = z.strictObject({
  source: z.enum(["new", "sdk", "sdk+postgres", "postgres"]),
  priorTurns: count,
  missingTurns: count,
  recoveredTurns: count,
  omittedTurns: count,
  truncatedAnswers: count,
  transcriptMissing: z.boolean(),
  lastInputTokens: count.optional(),
  compaction: z
    .strictObject({ trigger: z.enum(["auto", "manual"]), before: count, after: count.optional() })
    .optional(),
});
export type ContextReport = z.infer<typeof contextReport>;
export const run = z.object({
  artifact: artifactRef.nullish(),
  context: contextReport.nullable().default(null),
  trace: traceRef.nullable().default(null),
  runtimeId: z.uuid().nullable().default(null),
  id: z.uuid(),
  sessionId: z.uuid(),
  text: z.string(),
  answer: z.string(),
  files: z.array(fileInfo).default([]),
  steps: z.array(step).default([]),
  failure: z.string().nullable().default(null),
  usage: usage.nullable().default(null),
  feedback: feedback.default(null),
  thinking: timing
    .extend({ text: z.string().default("") })
    .nullable()
    .default(null),
  status: z.enum(["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]),
  sequence: z.number().int(),
  started: z.number(),
  finished: z.number().nullable(),
});
export const sessionPrompt = prompt.extend({
  continueFrom: z.uuid().optional(),
  artifact: artifactRef.optional(),
});
export const firstPrompt = prompt.extend({
  artifact: z.never().optional(),
  continueFrom: z.never().optional(),
  ref: z.string().length(64).nullish(),
});
export const submissionReceipt = run.pick({ id: true, sessionId: true });
export const submissionConflict = z.object({
  code: z.enum(["KEY_CONFLICT", "SESSION_BUSY", "STALE_CONTINUATION", "STALE_VERSION"]),
});
export type Session = z.infer<typeof session>;
export type Run = z.infer<typeof run>;

// Private control-to-agent data. Never include recovery text in public Run snapshots.
export const contextWindow = 16;
export const answerPreview = 1500;
const historyTurn = z.object({
  turn: z.number().int().positive(),
  status: z.enum(["SUCCEEDED", "INTERRUPTED", "CANCELLED", "FAILED"]),
  text: prompt.shape.text,
  answer: z
    .string()
    .max(answerPreview * 2)
    .nullable(),
  truncated: z.boolean(),
  gap: z.boolean(),
  failure: z.string().nullable().optional(),
  durationMs: z.number().nonnegative().nullable().optional(),
  publishedFiles: z.number().int().nonnegative().optional(),
  executionSteps: z.array(step.pick({ tool: true, status: true, exitCode: true })).optional(),
});
export const recoveryHistory = z.object({
  total: z.number().int().nonnegative(),
  gaps: z.number().int().nonnegative(),
  turns: z.array(historyTurn).max(contextWindow * 2),
});
export type RecoveryHistory = z.infer<typeof recoveryHistory>;
export const execution = prompt.extend({
  projectSource: z.array(artifact).min(1).max(5).optional(),
  artifactSource: artifact.extend({ name: fileName.regex(/\.html$/i) }).optional(),
  history: recoveryHistory.optional(),
  runId: z.uuid().optional(),
  runtimeId: z.uuid().optional(),
  sessionId: z.uuid(),
  target,
  resume: z.uuid().nullable(),
  workCheckpoint: z.uuid().optional(),
  versionedWorkspace: z.boolean().optional(),
});
export type Execution = z.infer<typeof execution>;
export const agentEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("context"), context: contextReport }),
  z.object({ type: z.literal("tool.progress") }),
  z.object({ type: z.literal("trace"), trace: traceRef }),
  z.object({ type: z.literal("thinking"), timing }),
  z.object({ type: z.literal("thinking.delta"), text: z.string().min(1) }),
  z.object({ type: z.literal("delta"), text: z.string().min(1) }),
  z.object({ type: z.literal("step"), step, workCheckpoint: z.uuid().optional() }),
  z.object({
    type: z.literal("error"),
    reason: z.enum(["parse", "limit", "model", "unavailable", "turn_limit"]),
  }),
  z.object({
    type: z.literal("done"),
    artifacts: z.array(artifact).max(5).optional(),
    usage: usage.optional(),
    sdkId: z.uuid().nullable(),
  }),
]);
export type AgentEvent = z.infer<typeof agentEvent>;
export const capabilities = z.object({ target, agents: z.array(agentTarget).optional() });
export type Capabilities = z.infer<typeof capabilities>;

export const runtimeHealth = capabilities.extend({
  project: traceRef.shape.project.optional(),
  runtimeId: z.uuid(),
  capacity: z.number().int().min(1).max(64),
  active: z.number().int().nonnegative(),
});
export type RuntimeHealth = z.infer<typeof runtimeHealth>;

const envelope = z.object({ runId: z.uuid(), sequence: count });
export const runEvent = z.discriminatedUnion("type", [
  envelope.extend({ type: z.enum(["run.created", "run.snapshot", "run.finished"]), run }),
  envelope.extend({ type: z.literal("run.started"), runtimeId: z.uuid() }),
  envelope.extend({ type: z.enum(["message.delta", "thinking.delta"]), text: z.string() }),
  envelope.extend({ type: z.literal("thinking.timing"), durationMs: timing.shape.durationMs }),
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
    case "tool.updated":
      return { ...next, steps: event.steps };
  }
}
export * from "./projects.ts";
