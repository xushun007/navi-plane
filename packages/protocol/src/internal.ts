import { z } from "zod";
import { timing } from "./common.ts";
import {
  artifact,
  capabilities,
  contextReport,
  fileName,
  gitEligible,
  plan,
  previewInactive,
  previewPort,
  previewRequest,
  projectInput,
  prompt,
  resultSchema,
  sandboxAction,
  sandboxResource,
  serviceAction,
  skillPreview,
  sourceRepository,
  step,
  target,
  terminalServer,
  traceRef,
  usage,
  workspaceGit,
} from "./public.ts";
import {
  workChanges,
  workEdit,
  workEntries,
  workPath,
  workSources,
  workspaceLimits,
} from "./workspace.ts";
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
  plan: plan.optional(),
  appliedSteering: z.array(prompt.shape.text).optional(),
  executionSteps: z.array(step.pick({ tool: true, status: true, exitCode: true })).optional(),
});
export const recoveryHistory = z.object({
  total: z.number().int().nonnegative(),
  gaps: z.number().int().nonnegative(),
  turns: z.array(historyTurn).max(contextWindow * 2),
});
export type RecoveryHistory = z.infer<typeof recoveryHistory>;
// Only the owning adapter interprets ref. It must never be used as a filesystem path.
const harnessState = z
  .strictObject({
    format: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
    ref: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[^\p{Cc}\p{Cs}]+$/u),
  })
  .nullable();
const publication = z.strictObject({ workspaceVersion: z.uuid(), harnessState });
export type Publication = z.infer<typeof publication>;
export const defaultSandboxRetentionSeconds = 2 * 60 * 60;
const sandboxScope = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional();
export const sandboxInfo = sandboxResource
  .pick({ cpu: true, memoryMB: true, startedAt: true, idleSeconds: true, retentionSeconds: true })
  .extend({
    sandboxScope,
    id: sandboxAction.shape.id,
    state: z.enum(["running", "paused", "released"]),
  });
export type SandboxInfo = z.infer<typeof sandboxInfo>;
export const sandboxRequest = sandboxAction.extend({
  sandboxScope,
  target: target.unwrap(),
  sessionId: z.uuid(),
  action: z.enum(["inspect", "pause", "resume", "destroy"]),
});
export type SandboxRequest = z.infer<typeof sandboxRequest>;
export const dispatchHeader = "x-navi-dispatch-id";
export const rejectionStatus = { draining: 503, capacity: 429, replaced: 409 } as const;
export const dispatchRejection = z.strictObject({
  type: z.literal("not_started"),
  reason: z.enum(["draining", "capacity", "replaced"]),
  runId: z.uuid(),
  runtimeId: z.uuid(),
  dispatchId: z.uuid(),
});

export const execution = prompt
  .extend({
    projectContext: projectInput.optional(),
    externalTask: z
      .strictObject({
        taskId: z.uuid(),
        inputVersion: z.string().max(120),
        stage: z.int().positive(),
        resultSchema: resultSchema.optional(),
      })
      .optional(),
    workspaceGit: workspaceGit.optional(),
    pinnedSource: z
      .strictObject({ repo: sourceRepository, commit: z.string().regex(/^[a-f0-9]{40}$/) })
      .optional(),
    personalSkill: skillPreview.optional(),
    disabledSkills: capabilities.shape.disabledSkills,
    projectSource: z.array(artifact).min(1).max(5).optional(),
    artifactSource: artifact.extend({ name: fileName.regex(/\.html$/i) }).optional(),
    history: recoveryHistory.optional(),
    runId: z.uuid().optional(),
    runtimeId: z.uuid().optional(),
    sandboxScope,
    storageScope: sandboxScope,
    sandboxId: sandboxAction.shape.id.optional(),
    sessionId: z.uuid(),
    workspaceKey: z.uuid().optional(),
    transcriptVersion: z.uuid().optional(),
    target,
    workspaceVersion: z.uuid().nullable(),
    harnessState,
    workCheckpoint: z.uuid().optional(),
  })
  .refine(
    (input) => !input.workspaceGit || gitEligible(input.target),
    "Git requires a compatible cloud workspace",
  )
  .refine(
    (input) => !input.harnessState || input.workspaceVersion !== null,
    "Missing workspace version",
  );
export type Execution = z.infer<typeof execution>;
export const mountPermit = z.strictObject({ runId: z.uuid(), runtimeId: z.uuid(), id: z.uuid() });
export const agentEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("mount.request"), id: z.uuid() }),
  z.object({ type: z.literal("sandbox"), sandbox: sandboxInfo }),
  z.object({ type: z.literal("steering"), id: z.uuid(), status: z.enum(["accepted", "applied"]) }),
  z.object({ type: z.literal("plan"), plan }),
  z.object({ type: z.literal("context"), context: contextReport }),
  z.object({ type: z.literal("tool.progress") }),
  z.object({ type: z.literal("trace"), trace: traceRef }),
  z.object({
    type: z.literal("thinking"),
    timing,
  }),
  z.object({ type: z.literal("thinking.delta"), text: z.string().min(1) }),
  z.object({ type: z.literal("delta"), text: z.string().min(1) }),
  z.object({ type: z.literal("step"), step, workCheckpoint: z.uuid().optional() }),
  z.object({
    type: z.literal("error"),
    // Optional narrowing keeps older controllers on the generic model error.
    modelFailure: z
      .enum([
        "model_auth",
        "model_billing",
        "model_rate_limit",
        "model_unavailable",
        "model_request",
      ])
      .optional(),
    reason: z.enum([
      "parse",
      "limit",
      "model",
      "unavailable",
      "turn_limit",
      "environment",
      "environment_unknown",
      "external_agent",
      "source_unavailable",
      "workspace_missing",
      "workspace_invalid",
      "workspace_unavailable",
    ]),
  }),
  z.object({
    type: z.literal("done"),
    artifacts: z.array(artifact).max(5).optional(),
    usage: usage.optional(),
    publication: publication.nullable(),
  }),
]);
export type AgentEvent = z.infer<typeof agentEvent>;

// Older agents may report only "model". Ignore model details for unrelated errors.
export function agentFailureReason(event: Extract<AgentEvent, { type: "error" }>) {
  return event.reason === "model" ? (event.modelFailure ?? event.reason) : event.reason;
}

export const executionProtocol = "workspace-v7-shared";
export const runtimeHealth = capabilities.extend({
  storageScope: sandboxScope,
  pinnedSource: z.literal(true).optional(),
  skillPackages: z.literal(true).optional(),
  sandboxScope,
  skillImport: z.literal(true).optional(),
  skillPolicy: z.literal(true).optional(),
  executionProtocol: z.literal(executionProtocol),
  project: traceRef.shape.project.optional(),
  runtimeId: z.uuid(),
  capacity: z.number().int().min(1).max(64),
  active: z.number().int().nonnegative(),
});
export type RuntimeHealth = z.infer<typeof runtimeHealth>;

const workRef = z.strictObject({
  sessionId: z.uuid(),
  workspaceVersion: z.uuid().nullable(),
  workCheckpoint: z.uuid().nullable(),
});
export const workspaceProbe = workRef.extend({
  transcriptVersion: z.uuid().optional(),
  runtimeId: z.uuid(),
});
export const workspaceProbeResult = z.strictObject({
  runtimeId: z.uuid(),
  state: z.enum(["ready", "workspace_missing", "workspace_invalid", "workspace_unavailable"]),
});
export type WorkspaceProbeState = z.infer<typeof workspaceProbeResult>["state"];

export const workspaceRequest = z.discriminatedUnion("action", [
  workRef.extend({ action: z.literal("list") }),
  workRef.extend({ action: z.literal("compare"), end: z.uuid(), path: workPath.optional() }),
  workRef.extend({ action: z.literal("import"), file: artifact, cloud: z.boolean() }),
  workRef.extend({ action: z.literal("restore") }),
  workRef.extend({ action: z.literal("read"), path: workPath }),
  workRef.extend({ action: z.literal("edit"), path: workPath, content: workEdit.shape.content }),
]);
export type WorkspaceRequest = z.infer<typeof workspaceRequest>;
export const workspaceReply = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), entries: workEntries }),
  z.strictObject({ action: z.literal("compare"), result: z.union([workChanges, workSources]) }),
  z.strictObject({ action: z.literal("import"), checkpoint: z.uuid() }),
  z.strictObject({ action: z.literal("restore"), checkpoint: z.uuid() }),
  z.strictObject({
    action: z.literal("read"),
    data: z.base64().max(4 * Math.ceil(workspaceLimits.maxFileBytes / 3)),
  }),
  z.strictObject({ action: z.literal("edit"), checkpoint: z.uuid(), entries: workEntries }),
]);
export type WorkspaceReply = z.infer<typeof workspaceReply>;

export const terminalOpen = sandboxRequest
  .omit({ action: true })
  .extend({
    sandboxScope: sandboxScope.unwrap(),
    type: z.literal("open"),
    workspaceVersion: z.uuid().nullable(),
    workCheckpoint: z.uuid().nullable(),
  })
  .strict();
export type TerminalOpen = z.infer<typeof terminalOpen>;
export const terminalEvent = z.discriminatedUnion("type", [
  ...terminalServer.options,
  z.strictObject({ type: z.literal("checkpoint"), checkpoint: z.uuid() }),
]);
export type TerminalEvent = z.infer<typeof terminalEvent>;

export const previewLookup = sandboxRequest
  .omit({ action: true })
  .extend({ sandboxScope: sandboxScope.unwrap() })
  .extend(previewRequest.shape)
  .strict();
export type PreviewLookup = z.infer<typeof previewLookup>;
export const previewEndpoint = z.discriminatedUnion("state", [
  previewInactive,
  z.strictObject({ state: z.literal("ready"), port: previewPort }),
]);
export type PreviewEndpoint = z.infer<typeof previewEndpoint>;

export const serviceRequest = terminalOpen
  .omit({ type: true })
  .extend({ command: serviceAction })
  .strict()
  .refine((value) => value.command.id === value.id);
export type ServiceRequest = z.infer<typeof serviceRequest>;

export const volumeLookup = sandboxRequest
  .omit({ action: true })
  .extend({
    sandboxScope: sandboxScope.unwrap(),
    storageScope: sandboxScope,
    path: workPath.optional(),
  })
  .strict();
export const volumeReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("list"),
    entries: workEntries,
    revision: z.hash("sha256"),
    skipped: z.int().nonnegative(),
  }),
  z.strictObject({
    state: z.literal("file"),
    content: z
      .string()
      .max(4 * Math.ceil(workspaceLimits.maxFileBytes / 3))
      .base64(),
    revision: z.hash("sha256"),
  }),
  z.strictObject({ state: z.enum(["missing", "unavailable", "overflow"]) }),
]);

export const volumeImport = volumeLookup
  .omit({ path: true })
  .extend({ file: artifact, version: z.hash("sha256") })
  .strict();
export const volumeImportResult = z.enum([
  "imported",
  "conflict",
  "stale",
  "unavailable",
  "unknown",
]);
