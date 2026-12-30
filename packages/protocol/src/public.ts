import { resultSchema, taskResult } from "./task-result.ts";

export * from "./task-result.ts";

import { count, timing } from "./common.ts";
import {
  artifact,
  artifactRef,
  fileInfo,
  planTitle,
  sessionInputs,
  step,
  uploads,
} from "./files.ts";

export * from "./files.ts";
export * from "./project-context.ts";
export * from "./registry.ts";
export * from "./verification.ts";
export * from "./workspace-model.ts";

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
export const skillProfile = z.strictObject({
  name: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
  version: z.string().regex(/^[a-f0-9]{64}$/),
});
export const approvalDecision = z.strictObject({ id: z.uuid(), allow: z.boolean() });
export const approvalReceipt = approvalDecision.extend({
  runId: z.uuid(),
  decidedAt: z.iso.datetime(),
  runtimeId: z.uuid().nullable(),
  owner: identity,
});
export const mcpProfile = z.strictObject({
  requireApproval: z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/))
    .min(1)
    .max(16)
    .optional(),
  toolSearch: z.literal(true).optional(),
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  tools: z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/))
    .min(1)
    .max(16),
  version: z.string().regex(/^[a-f0-9]{64}$/),
});
export type McpProfile = z.infer<typeof mcpProfile>;
const extensions = z.strictObject({
  skills: z.array(skillProfile).min(1).max(16).optional(),
  mcp: z.array(mcpProfile).min(1).max(8).optional(),
});
export const agentProfile = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(240),
  ...extensions.shape,
  tools: z
    .array(z.enum(["save_file", "bash"]))
    .max(2)
    .refine((items) => new Set(items).size === items.length),
});
// Targets created before harness metadata was introduced all used Claude.
export const externalHarness = "External HTTP";
export const codexHarness = "Codex App Server";
export const defaultHarness = "Claude Agent SDK";
const modelTarget = z.object({
  extensions: extensions.optional(),
  harness: z.string().trim().min(1).max(64).optional(),
  sandbox: z.boolean().optional(),
  cloud: z
    .object({
      storage: z.literal("agenticfs").optional(),
      workRoot: z.literal("volume").optional(),
      allowInternet: z.boolean(),
      allowedDomains: z.array(z.hostname()).min(1).max(64).optional(),
    })
    .optional(),
  model: z.string().min(1),
  ref: z.string().length(64),
});
export const target = modelTarget.extend({ agent: agentProfile.optional() }).nullable();
const agentTarget = modelTarget.extend({ agent: agentProfile });
export type AgentTarget = z.infer<typeof agentTarget>;
export type Target = z.infer<typeof target>;

// Adapter support, not proof of a successful resume or a provider event.
// Never accept feature flags from the browser or provider configuration.
export interface HarnessCapabilities {
  readonly steering: boolean;
  readonly resume: "native" | "history" | "none";
  readonly reasoning: "text" | "status" | "none";
  readonly usage: boolean;
  readonly rewindConversation: boolean;
  readonly sdkTools: boolean;
}

const unsupported: HarnessCapabilities = Object.freeze({
  steering: false,
  resume: "none",
  reasoning: "none",
  usage: false,
  rewindConversation: false,
  sdkTools: false,
});

const profiles = new Map<string, HarnessCapabilities>([
  [
    defaultHarness,
    {
      ...unsupported,
      steering: true,
      resume: "native",
      reasoning: "text",
      usage: true,
      sdkTools: true,
    },
  ],
  [
    codexHarness,
    { ...unsupported, steering: true, resume: "history", reasoning: "status", usage: true },
  ],
  [externalHarness, { ...unsupported, usage: true }],
]);

export function harnessCapabilities(binding: Target | undefined): HarnessCapabilities {
  if (!binding) return unsupported;
  return profiles.get(binding.harness ?? defaultHarness) ?? unsupported;
}

// Both the catalog and execution derive eligibility from their own trusted configuration.
export function builtinPolicy(
  config: { sandbox?: boolean; agent?: Pick<z.infer<typeof agentProfile>, "tools"> },
  history: boolean,
  project: boolean,
) {
  const { agent } = config;
  const save = !agent || agent.tools.includes("save_file");
  const bash = !!config.sandbox || !!agent?.tools.includes("bash");
  return {
    file: save && !project,
    project: save && project,
    bash,
    review: history && (!agent || bash),
  };
}
function sameExtensions(a?: z.infer<typeof extensions>, b?: z.infer<typeof extensions>) {
  return (
    a?.skills?.length === b?.skills?.length &&
    (a?.skills ?? []).every((skill, i) => {
      const other = b?.skills?.[i];
      return (
        skill.name === other?.name &&
        skill.version === other.version &&
        skill.description === other.description
      );
    }) &&
    a?.mcp?.length === b?.mcp?.length &&
    (a?.mcp ?? []).every((server, i) => {
      const other = b?.mcp?.[i];
      return (
        server.name === other?.name &&
        server.version === other.version &&
        server.toolSearch === other.toolSearch &&
        server.requireApproval?.join(",") === other.requireApproval?.join(",") &&
        server.tools.join(",") === other.tools.join(",")
      );
    })
  );
}
export function matchesTarget(a: Target, b: Target) {
  if (!a || !b) return a === b;
  return (
    a.ref === b.ref &&
    (a.harness ?? defaultHarness) === (b.harness ?? defaultHarness) &&
    a.model === b.model &&
    Boolean(a.sandbox) === Boolean(b.sandbox) &&
    a.cloud?.storage === b.cloud?.storage &&
    a.cloud?.workRoot === b.cloud?.workRoot &&
    a.cloud?.allowInternet === b.cloud?.allowInternet &&
    a.cloud?.allowedDomains?.join(",") === b.cloud?.allowedDomains?.join(",") &&
    a.agent?.id === b.agent?.id &&
    sameExtensions(a.agent, b.agent) &&
    sameExtensions(a.extensions, b.extensions) &&
    a.agent?.tools.join(",") === b.agent?.tools.join(",")
  );
}

const githubCommit = z.string().regex(/^[a-f0-9]{40}$/);
export const skillAssetPath = z
  .string()
  .max(200)
  .regex(/^(?:[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\/){0,8}[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u);
export const skillAssets = z
  .array(z.strictObject({ path: skillAssetPath, content: z.string().max(65536) }))
  .min(1)
  .max(32);
export type SkillAssets = z.infer<typeof skillAssets>;
const githubSource = z.strictObject({
  repo: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i)
    .refine((s) => !s.includes(".."))
    .toLowerCase(),
  path: z
    .string()
    .max(300)
    .regex(/^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*SKILL\.md$/),
  includeFiles: z.literal(true).optional(),
  commit: githubCommit.optional(),
});
const manifest = z.string().min(1).max(65536);
const localSource = z.strictObject({
  repo: z.literal("local"),
  path: z.literal("SKILL.md"),
  assets: skillAssets.optional(),
  content: manifest,
  commit: skillProfile.shape.version.optional(),
});
const archiveSource = localSource
  .omit({ content: true, assets: true })
  .extend({ archive: z.base64().max(1500000) });
export const skillSource = z.union([githubSource, localSource, archiveSource]);
const remote = githubSource.extend({ commit: githubCommit, profile: skillProfile });
const local = localSource
  .omit({ content: true, assets: true })
  .extend({ commit: skillProfile.shape.version, profile: skillProfile });
export const skillRevision = z.union([remote, local]);
const recordFields = { id: z.uuid(), active: z.boolean(), hasAssets: z.boolean().optional() };
export const skillPreview = z.union([
  remote.extend({ content: manifest, assets: skillAssets.optional() }),
  local.extend({ content: manifest, assets: skillAssets.optional() }),
]);
export const skillRecord = z.union([remote.extend(recordFields), local.extend(recordFields)]);
const previous = z.uuid().nullable();
export const skillInstall = z.union([
  remote.extend({ previous }),
  local.extend({ content: manifest, assets: skillAssets.optional(), previous }),
]);
export const skillActivation = z.strictObject({ id: z.uuid(), previous: z.uuid().nullable() });
export type SkillRecord = z.infer<typeof skillRecord>;
export const personalSkills = z.array(skillRecord).max(16);
const runStatus = z.enum(["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
export const session = z.object({
  latest: z.object({ id: z.uuid(), status: runStatus }).nullish(),
  projectId: z
    .uuid()
    .nullish()
    .transform((id) => id ?? undefined),
  id: z.uuid(),
  title: z.string(),
  target,
  personalSkills: personalSkills.nullish(),
});
const tokenCounts = z.object({
  input: count,
  output: count,
  read: count,
  write: count,
});
export const usage = tokenCounts.extend({
  cost: z.object({ currency: z.enum(["USD", "CNY"]), amount: z.number().nonnegative() }).nullable(),
});
export type Usage = z.infer<typeof usage>;
export const feedback = z.enum(["up", "down"]).nullable();
export const totalTokens = (value: z.infer<typeof tokenCounts>) =>
  value.input + value.output + value.read + value.write;
export const traceRef = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  project: z.string().regex(/^[0-9a-f]{64}$/),
});
export const traceLink = z.object({ url: z.url({ protocol: /^https?$/ }) });
export const timingKeys = [
  "queueMs",
  "historyReadMs",
  "workspacePrepareMs",
  "contextRestoreMs",
  "harnessInitMs",
  "modelFirstEventMs",
  "llmTtftMs",
  "firstOutputMs",
] as const;
// Only counts, durations and the recovery method can leave the Agent. No prompt or SDK path.
export const contextReport = z.strictObject({
  queueMs: count.optional(),
  historyReadMs: count.optional(),
  workspacePrepareMs: count.optional(),
  harnessInitMs: count.optional(),
  contextRestoreMs: count.optional(),
  modelFirstEventMs: count.optional(),
  llmTtftMs: count.optional(),
  firstOutputMs: count.optional(),
  source: z.enum(["new", "sdk", "sdk+postgres", "postgres"]),
  priorTurns: count,
  missingTurns: count,
  recoveredTurns: count,
  omittedTurns: count,
  omittedSteering: count.optional(),
  truncatedAnswers: count,
  transcriptMissing: z.boolean(),
  lastInputTokens: count.optional(),
  modelContextWindow: count.positive().optional(),
  reasoningOutputTokens: count.optional(),
  modelPhase: z.enum(["active", "compacting", "finalizing"]).optional(),
  compacted: z.boolean().optional(),
  modelProgress: tokenCounts
    .extend({ calls: count.positive().optional(), limitHits: count.optional() })
    .strict()
    .optional(),
  compaction: z
    .strictObject({ trigger: z.enum(["auto", "manual"]), before: count, after: count.optional() })
    .optional(),
});
export type ContextReport = z.infer<typeof contextReport>;
export const plan = z
  .array(
    z.strictObject({
      title: planTitle,
      status: z.enum(["pending", "in_progress", "completed"]),
    }),
  )
  .max(50);
export type Plan = z.infer<typeof plan>;
export const steerInput = z.strictObject({
  id: z.uuid().toLowerCase(),
  text: prompt.shape.text.refine((v) => !v.includes("\0") && !/\p{Cs}/u.test(v)),
});
export type SteerInput = z.infer<typeof steerInput>;
export const steeringItem = steerInput.extend({
  status: z.enum(["queued", "accepted", "applied"]),
  created: z.number().nonnegative(),
});
export type SteeringItem = z.infer<typeof steeringItem>;
export const eventOrigin = z.strictObject({
  source: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  eventId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
});
const eventMessage = eventOrigin.extend({ text: steerInput.shape.text });
export const httpEvent = z.union([
  eventMessage.extend({
    ref: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  }),
  eventMessage.extend({ sessionId: z.uuid().toLowerCase() }),
]);
export type HttpEvent = z.infer<typeof httpEvent>;
export const run = z.object({
  origin: eventOrigin.nullish(),
  workChanges: z.boolean().optional(),
  steering: z.array(steeringItem).default([]),
  plan: plan.default([]),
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
  status: runStatus,
  sequence: z.number().int(),
  started: z.number(),
  finished: z.number().nullable(),
});
export const sessionPrompt = prompt.extend({
  projectId: z.never().optional(),
  files: sessionInputs.optional(),
  continueFrom: z.uuid().optional(),
  artifact: artifactRef.optional(),
});
export const firstPrompt = prompt.extend({
  projectId: z.uuid().toLowerCase().optional(),
  files: uploads
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length)
    .optional(),
  artifact: z.never().optional(),
  continueFrom: z.never().optional(),
  ref: z.string().length(64).nullish(),
});
export const submissionReceipt = run.pick({ id: true, sessionId: true });
export const submissionConflict = z.object({
  code: z.enum([
    "INVALID_INPUTS",
    "WORKSPACE_ARCHIVED",
    "WORKSPACE_INACTIVE",
    "KEY_CONFLICT",
    "SESSION_BUSY",
    "SANDBOX_UNCONFIRMED",
    "STALE_CONTINUATION",
    "STALE_VERSION",
  ]),
});
export type Session = z.infer<typeof session>;
export type Run = z.infer<typeof run>;

export const skillPreference = z.strictObject({
  version: skillProfile.shape.version,
  enabled: z.boolean(),
});
export const mcpCheck = z.strictObject({
  ref: z.string().regex(/^[a-f0-9]{64}$/),
  version: mcpProfile.shape.version,
});
export const mcpFailure = z.enum([
  "timeout",
  "auth",
  "endpoint",
  "transport",
  "handshake",
  "discovery",
  "missing",
  "schema",
]);
export type McpFailure = z.infer<typeof mcpFailure>;
export const mcpProbe = z.strictObject({
  failure: mcpFailure.optional(),
  inputs: z
    .array(
      z.strictObject({
        name: mcpProfile.shape.tools.element,
        parameters: z
          .array(z.strictObject({ name: mcpProfile.shape.tools.element, required: z.boolean() }))
          .max(64),
      }),
    )
    .max(16)
    .optional(),
  definitionBytes: z.int().nonnegative().optional(),
  connected: z.boolean(),
});
export type McpProbe = z.infer<typeof mcpProbe>;
export const mcpResult = mcpProbe.extend({ durationMs: z.number().nonnegative() });
export const activity = z.array(
  z.strictObject({
    id: step.shape.id,
    tool: step.shape.tool,
    name: z.string().max(128).nullable(),
    status: z.enum(["success", "failed", "running", "interrupted"]),
    durationMs: z.number().nonnegative().nullable(),
    exitCode: z.number().int().nullable(),
    time: z.number(),
  }),
);
export const capabilities = z.object({
  registrySearch: z.literal(true).optional(),
  skillPackages: z.literal(true).optional(),
  personalSkills: personalSkills.optional(),
  disabledSkills: z.array(skillProfile.shape.version).optional(),
  target,
  defaults: z.array(modelTarget).optional(),
  continuations: z.array(target.unwrap()).optional(),
  agents: z.array(agentTarget).optional(),
});
export type Capabilities = z.infer<typeof capabilities>;
export * from "./projects.ts";
export * from "./workspace.ts";

const sandboxId = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
export const sandboxAction = z.strictObject({
  id: sandboxId,
  action: z.enum(["pause", "resume", "destroy"]),
});
export const sandboxResource = z.strictObject({
  unconfirmed: z.boolean().optional(),
  state: z.enum(["empty", "running", "paused", "released", "unknown"]),
  id: sandboxId.optional(),
  cpu: z.number().positive().optional(),
  memoryMB: z.number().positive().optional(),
  startedAt: z.number().nonnegative().optional(),
  lastUsedAt: z.number().nonnegative().optional(),
  activeMs: z.number().nonnegative(),
  estimatedCny: z.number().nonnegative().optional(),
  busy: z.boolean(),
  idleSeconds: z.number().int().positive(),
  retentionSeconds: z.number().int().positive(),
});
export type SandboxResource = z.infer<typeof sandboxResource>;

export const terminalClient = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("input"), data: z.string().min(1).max(16384) }),
  z.strictObject({
    type: z.literal("resize"),
    cols: z.int().min(2).max(500),
    rows: z.int().min(1).max(250),
  }),
  z.strictObject({ type: z.literal("close") }),
  z.strictObject({ type: z.literal("save") }),
]);
export type TerminalClient = z.infer<typeof terminalClient>;
export const terminalServer = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), direct: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("output"), data: z.base64().max(262144) }),
  z.strictObject({ type: z.literal("saved") }),
  z.strictObject({ type: z.literal("error"), code: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }),
  z.strictObject({ type: z.literal("closed") }),
]);
export type TerminalServer = z.infer<typeof terminalServer>;

// Only user application ports. Never expose the guest's envd control channel.
export const previewPort = z
  .int()
  .min(1024)
  .max(65535)
  .refine((port) => port !== 49983);
export const previewRequest = z.strictObject({ port: previewPort.optional() });
export const previewInactive = z.strictObject({
  state: z.enum(["idle", "paused", "unavailable", "disabled"]),
});
export const previewResult = z.discriminatedUnion("state", [
  previewInactive,
  z.strictObject({
    state: z.literal("ready"),
    port: previewPort,
    url: z.url(),
    expiresAt: z.int().positive(),
  }),
]);
export type PreviewRequest = z.infer<typeof previewRequest>;
export type PreviewResult = z.infer<typeof previewResult>;

const serviceRevision = z.string().regex(/^[a-f0-9]{64}$/);
export const serviceAction = z.discriminatedUnion("action", [
  z.strictObject({ id: sandboxId, action: z.literal("list") }),
  z.strictObject({ id: sandboxId, action: z.literal("logs"), port: previewPort }),
  z.strictObject({
    id: sandboxId,
    action: z.enum(["start", "stop"]),
    port: previewPort,
    revision: serviceRevision,
  }),
]);
export type ServiceAction = z.infer<typeof serviceAction>;
export const serviceInfo = z.strictObject({
  port: previewPort,
  listening: z.boolean(),
  state: z.enum(["running", "stopped", "external"]),
  revision: serviceRevision,
  pid: z.int().positive().nullable(),
});
export type ServiceInfo = z.infer<typeof serviceInfo>;
export const serviceReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("ready"),
    services: z.array(serviceInfo).max(64),
    truncated: z.boolean(),
  }),
  z.strictObject({ state: z.literal("logs"), log: z.string().max(32768) }),
  z.strictObject({ state: z.enum(["started", "stopped", "conflict", "unavailable", "unknown"]) }),
]);
export type ServiceReply = z.infer<typeof serviceReply>;

export const parallelInput = z.strictObject({
  a: prompt.shape.text,
  b: prompt.shape.text,
});
const parallelTask = run
  .pick({ id: true, sessionId: true, text: true, status: true, answer: true })
  .extend({
    branch: z.string(),
    truncated: z.boolean(),
  });
export const parallelPair = z.object({ key: z.uuid(), a: parallelTask, b: parallelTask });
export type ParallelPair = z.infer<typeof parallelPair>;

export const executionScope = z.enum(["all", "active", "history"]);
export type ExecutionScope = z.infer<typeof executionScope>;
export const executionSummary = run
  .pick({
    id: true,
    sessionId: true,
    text: true,
    status: true,
    started: true,
    finished: true,
    sequence: true,
  })
  .extend({
    dispatched: z.boolean(),
    preparing: z.boolean().optional(),
    steps: z.number().int().nonnegative(),
    title: z.string(),
  });
export type ExecutionSummary = z.infer<typeof executionSummary>;
export const executionPage = z.object({
  items: executionSummary.array(),
  more: z.boolean(),
  resources: z
    .object({
      active: count,
      preparing: count,
      queued: count,
      ownerLimit: count,
      globalFull: z.boolean(),
    })
    .optional(),
});

const taskText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/[\0\p{Cs}]/u.test(s));
const fileCheck = z.strictObject({
  name: artifact.shape.name,
  sha256: z.hash("sha256").toLowerCase(),
});
export const sourceRepository = z
  .string()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/)
  .refine((repo) => !repo.includes("..") && !repo.endsWith(".git"));
export const taskSpec = z
  .strictObject({
    goal: taskText(300),
    projectId: z.uuid().toLowerCase().optional(),
    assigneeRef: modelTarget.shape.ref.optional(),
    parentId: z.uuid().toLowerCase().optional(),
    inputVersion: taskText(120),
    inputRepository: sourceRepository.optional(),
    resultSchema: resultSchema.optional(),
    inputArtifact: z
      .strictObject({ sessionId: z.uuid().toLowerCase(), fileId: z.uuid().toLowerCase() })
      .optional(),
    deliverable: taskText(150),
    criteria: taskText(200),
    sessionId: z.uuid().optional(),
    stages: z.array(taskText(160)).nonempty().optional(),
    startAt: z.iso
      .datetime({ precision: 3 })
      .refine((x) => !x.startsWith("0000"))
      .optional(),
    maxRuns: z.int32().positive().optional(),
    dependsOn: z
      .array(z.uuid().toLowerCase())
      .nonempty()
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    maxTokens: z.int().positive().optional(),
    maxCost: z
      .strictObject({ currency: z.enum(["USD", "CNY"]), amount: z.number().positive() })
      .optional(),
    stageChecks: z
      .array(fileCheck.extend({ stage: z.int().positive() }))
      .nonempty()
      .optional(),
    autoAccept: fileCheck.optional(),
    maxCorrections: z.int().min(1).max(3).optional(),
  })
  .refine(
    (s) =>
      !s.stageChecks ||
      (s.stageChecks.every((c) => c.stage < (s.stages?.length ?? 1)) &&
        new Set(s.stageChecks.map((c) => c.stage)).size === s.stageChecks.length),
  )
  // Reserve space in the 1000-character prompt for the full instruction and stage guidance.
  .refine(
    (s) =>
      !s.resultSchema ||
      (!s.autoAccept &&
        s.goal.length +
          s.inputVersion.length +
          s.deliverable.length +
          s.criteria.length +
          JSON.stringify(s.resultSchema).length <=
          700),
  )
  .refine((s) => !s.inputRepository || /^[a-f0-9]{40}$/.test(s.inputVersion))
  .refine((s) => !s.inputArtifact || /^[a-f0-9]{64}$/.test(s.inputVersion))
  .refine((s) => !s.maxCorrections || Boolean(s.stageChecks || s.autoAccept))
  .refine((s) => !(s.assigneeRef && s.sessionId))
  .refine((s) => !s.startAt || Boolean((s.sessionId || s.assigneeRef) && s.stages))
  .refine((s) => !s.maxRuns || s.maxRuns >= (s.stages?.length ?? 1));
export type TaskSpec = z.infer<typeof taskSpec>;
const revision = z.number().int().nonnegative();
export function canAdvise(t: Target) {
  return (
    !!t?.agent &&
    !t.agent.tools.length &&
    !t.agent.skills &&
    !t.agent.mcp &&
    !t.extensions &&
    !t.cloud &&
    !t.sandbox &&
    (!t.harness || t.harness === defaultHarness)
  );
}
const proposedStages = z.array(taskText(160).refine((x) => !/[\r\n]/.test(x))).nonempty();
const suggestion = z.strictObject({ stages: proposedStages });
const assessment = z.strictObject({
  verdict: z.enum(["pass", "revise", "insufficient"]),
  score: z.int().min(0).max(100),
  evidence: taskText(800),
  gaps: taskText(800),
});
export function readAdvice(purpose: "plan" | "assess", answer: string) {
  try {
    const value: unknown = JSON.parse(answer);
    return purpose === "plan" ? suggestion.parse(value) : assessment.parse(value);
  } catch {
    return undefined;
  }
}
export const taskAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("assign"), revision, ref: modelTarget.shape.ref.nullable() }),
  z
    .strictObject({
      action: z.literal("advise"),
      revision,
      purpose: z.enum(["plan", "assess"]),
      ref: z.string().length(64),
      includeLogs: z.literal(true).optional(),
      outputIds: z
        .array(z.uuid().toLowerCase())
        .nonempty()
        .refine((ids) => new Set(ids).size === ids.length)
        .optional(),
    })
    .refine((a) => (!a.outputIds && !a.includeLogs) || a.purpose === "assess"),
  z.strictObject({ action: z.literal("adopt"), revision, runId: z.uuid(), stages: proposedStages }),
  z.strictObject({
    action: z.literal("run"),
    revision,
    instruction: taskText(160),
    continueFrom: z.uuid().optional(),
    ref: z.string().length(64).nullish(),
  }),
  z.strictObject({
    action: z.enum(["accept", "reject"]),
    revision,
    runId: z.uuid(),
    note: taskText(500),
  }),
  z.strictObject({ action: z.literal("cancel"), revision, note: taskText(500) }),
]);
export type TaskAction = z.infer<typeof taskAction>;
export const taskSummary = z.object({
  id: z.uuid(),
  spec: taskSpec,
  executor: target.optional(),
  sessionId: z.uuid().nullable(),
  workspaceId: z.uuid().nullable(),
  revision,
  stage: z.int().positive(),
  dueAt: z.string().nullable(),
  dispatchError: z.string().nullable(),
  prerequisites: z.array(
    z.object({
      id: z.uuid(),
      goal: z.string(),
      state: z.enum(["waiting", "cancelled", "delivered"]),
    }),
  ),
  status: z.enum([
    "ADVISING",
    "WAITING",
    "SCHEDULED",
    "CHECKING",
    "DRAFT",
    "RUNNING",
    "REVIEW",
    "CHANGES",
    "BLOCKED",
    "DELIVERED",
    "CANCELLED",
  ]),
  updated: z.string(),
  count: z.number().int(),
  cancellation: z.string().nullable(),
});
export const taskPage = z.object({ items: taskSummary.array(), more: z.boolean() });
const taskOutput = fileInfo.extend({ kind: z.literal("output") });
const taskLink = z.object({ id: z.uuid(), goal: z.string() });
export const taskDetail = taskSummary.extend({
  result: taskResult.optional(),
  parent: taskLink.nullish(),
  children: taskLink
    .extend({ state: z.enum(["open", "delivered", "cancelled"]) })
    .array()
    .optional(),
  assignments: z
    .array(
      z.object({ revision, at: z.iso.datetime({ offset: true }), target: agentTarget.nullable() }),
    )
    .optional(),
  outputs: z.array(taskOutput),
  advice: z.array(
    run.pick({ id: true, status: true, answer: true, sessionId: true }).extend({
      revision: z.int(),
      purpose: z.enum(["plan", "assess"]),
      subject: z.uuid().nullable(),
      advisor: z.string(),
      evidence: z.array(taskOutput),
      includedLogs: z.boolean().default(false),
      applied: z.array(z.string()).nullable(),
    }),
  ),
  budget: z.object({
    tokens: z.number(),
    amount: z.number(),
    reason: z.enum(["USAGE_UNKNOWN", "TOKEN_LIMIT", "COST_LIMIT", "COST_UNKNOWN"]).nullable(),
  }),
  attempts: z.array(
    run.pick({ id: true, status: true, started: true }).extend({
      runtimeId: z.uuid().nullish(),
      failure: z.string().nullish(),
      finished: z.number().nullish(),
      stage: z.int().positive(),
      scheduled: z.boolean(),
      correctionOf: z.uuid().nullish(),
      outputs: z.array(taskOutput).default([]),
      verification: z.enum(["matched", "mismatch"]).nullable(),
      verificationSkipped: z
        .object({
          reason: z.literal("OWNER_DISABLED"),
          at: z.iso.datetime({ offset: true }),
        })
        .nullish(),
      instruction: z.string(),
      decision: z.enum(["accept", "reject"]).nullable(),
      note: z.string().nullable(),
      reviewedAt: z.string().nullable(),
    }),
  ),
});
export type TaskDetail = z.infer<typeof taskDetail>;

export const runtimeAdmission = z.strictObject({
  paused: z.boolean(),
  revision: z.uuid().nullable(),
});
export type RuntimeAdmission = z.infer<typeof runtimeAdmission>;
export const dashboardHours = z.enum(["1", "24", "168"]);
export type DashboardHours = z.infer<typeof dashboardHours>;
const observedRun = run.pick({ id: true, sessionId: true, started: true });
export const sandboxInventory = z.object({
  running: count,
  paused: count,
  uncertain: count,
  total: count,
  items: z
    .array(
      z.object({
        sessionId: z.uuid(),
        id: sandboxId.nullable(),
        state: z.enum(["running", "paused", "released"]).nullable(),
        lastUsedAt: z.number().nullable(),
        observedAt: z.number().nullable(),
        retentionSeconds: z.number().positive().nullable(),
        dueAt: z.number().nullable(),
        busy: z.boolean(),
        writer: z.boolean(),
        scoped: z.boolean(),
        uncertain: z.boolean(),
        pending: sandboxAction.shape.action.or(z.enum(["terminal", "service"])).nullable(),
      }),
    )
    .max(20),
});
export type SandboxInventory = z.infer<typeof sandboxInventory>;

export const dashboard = z.object({
  sandboxes: sandboxInventory.optional(),
  actor: identity,
  at: count,
  hours: dashboardHours,
  canManageRuntimes: z.boolean().default(false),
  resources: executionPage.shape.resources.unwrap(),
  nodes: z.array(
    z.object({
      slot: count,
      healthy: z.boolean(),
      runtimeId: z.uuid().nullable(),
      active: count.nullable(),
      capacity: count.nullable(),
      admission: runtimeAdmission.extend({ reserved: count }).optional(),
    }),
  ),
  buckets: z
    .array(z.object({ succeeded: count, failed: count, interrupted: count, cancelled: count }))
    .min(1),
  p95Ms: count.nullable(),
  phaseTimings: z
    .array(
      z.object({ key: z.enum(timingKeys), samples: count.positive(), p50Ms: count, p95Ms: count }),
    )
    .default([]),
  tokens: count,
  metered: count,
  incidents: z.array(
    observedRun.extend({
      finished: z.number(),
      status: z.enum(["FAILED", "INTERRUPTED"]),
      reason: z.enum(["timeout", "runtime", "workspace", "model", "other"]),
      runtimeId: z.uuid().nullish(),
      traceId: traceRef.shape.id.nullish(),
      observedSandboxId: sandboxId.nullish(),
      sessionSandbox: z.object({ id: sandboxId, state: sandboxResource.shape.state }).nullish(),
    }),
  ),
  live: z.array(observedRun.extend({ phase: z.enum(["active", "preparing", "queued"]) })),
});
export type Dashboard = z.infer<typeof dashboard>;
