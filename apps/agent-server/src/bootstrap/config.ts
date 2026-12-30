import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { SandboxRequest } from "@navi/protocol/internal";
import {
  type AgentTarget,
  agentProfile,
  defaultHarness,
  externalHarness,
  matchesTarget,
  mcpProfile,
  skillProfile,
  type Target,
} from "@navi/protocol/public";
import { z } from "zod";
import { type McpBinding, mcpDefinitions } from "../capabilities/mcp.ts";
import { type SkillBinding, skillLoader } from "../capabilities/skills.ts";
import { rates } from "../harness/usage.ts";
import {
  allowsSandboxAction,
  type E2BConfig,
  parseSandbox,
  sandboxEnvironment,
  sandboxScope,
  storageScope,
  volumeBacked,
} from "../sandbox/config.ts";

export const codexHarness = "Codex App Server";
const reasoningEffort = z.enum(["low", "medium", "high", "xhigh", "max"]);

export interface Provider {
  effort?: z.infer<typeof reasoningEffort>;
  sandbox?: boolean;
  cloud?: E2BConfig;
  githubSessions?: string[];
  skills?: SkillBinding[];
  mcp?: McpBinding[];
  agent?: z.infer<typeof definition>;
  pricing?: ReturnType<typeof rates>;
  key: string;
  model: string;
  baseURL: string;
}

export function parseProvider(env: NodeJS.ProcessEnv): Provider | null {
  const key = env.MODEL_API_KEY?.trim();
  const model = env.MODEL_NAME?.trim();
  const address = env.MODEL_BASE_URL?.trim();
  if (!key || !model || !address || !URL.canParse(address)) return null;
  const url = new URL(address);
  const local =
    url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  const raw = env.MODEL_REASONING_EFFORT?.trim();
  const effort = reasoningEffort.optional().safeParse(raw || undefined);
  if (!effort.success) throw new Error("Invalid MODEL_REASONING_EFFORT");
  return {
    key,
    model,
    effort: effort.data,
    pricing: rates(env.MODEL_PRICING),
    baseURL: url.href.replace(/\/+$/, ""),
  };
}

// Never combine an endpoint override with credentials from another source.
function environment(): NodeJS.ProcessEnv {
  if (process.env.NODE_ENV === "production") return process.env;
  if (
    ["MODEL_NAME", "MODEL_API_KEY", "MODEL_BASE_URL"].some(
      (name) => process.env[name] !== undefined,
    )
  )
    return process.env;
  try {
    const env = parseEnv(readFileSync(new URL("../../../../.env", import.meta.url), "utf8"));
    const combined = sandboxEnvironment(env, process.env);
    const overrides = Object.entries(process.env).filter(([key]) => key.startsWith("NAVI_MCP_"));
    if (overrides.length) {
      for (const key of Object.keys(combined))
        if (key.startsWith("NAVI_MCP_")) delete combined[key];
      Object.assign(combined, Object.fromEntries(overrides));
    }
    const codexOverrides = Object.entries(process.env).filter(
      ([key]) => key.startsWith("NAVI_CODEX_") && key !== "NAVI_CODEX_BIN",
    );
    if (codexOverrides.length) {
      for (const key of Object.keys(combined))
        if (key.startsWith("NAVI_CODEX_")) delete combined[key];
      Object.assign(combined, Object.fromEntries(codexOverrides));
    }
    return {
      ...combined,
      NAVI_DEFAULT_CAPABILITIES:
        process.env.NAVI_DEFAULT_CAPABILITIES ?? env.NAVI_DEFAULT_CAPABILITIES,
      NAVI_SKILLS_DIR: process.env.NAVI_SKILLS_DIR ?? env.NAVI_SKILLS_DIR,
      MODEL_REASONING_EFFORT: process.env.MODEL_REASONING_EFFORT ?? env.MODEL_REASONING_EFFORT,
      NAVI_DEFAULT_SANDBOX: process.env.NAVI_DEFAULT_SANDBOX ?? env.NAVI_DEFAULT_SANDBOX,
      NAVI_GITHUB_SESSIONS: process.env.NAVI_GITHUB_SESSIONS ?? env.NAVI_GITHUB_SESSIONS,
      NAVI_EXTERNAL_AGENTS: process.env.NAVI_EXTERNAL_AGENTS ?? env.NAVI_EXTERNAL_AGENTS,
      NAVI_AGENTS: process.env.NAVI_AGENTS ?? env.NAVI_AGENTS,
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return process.env;
    throw error;
  }
}
// Keep the existing local references stable. Pin cloud sessions to a template,
// endpoint and network policy, independent of secret rotation and host capacity.
function binding(identity: unknown[], cloud?: E2BConfig) {
  if (cloud)
    identity.push("e2b-v1", cloud.apiUrl, cloud.domain, cloud.template, cloud.allowInternet);
  if (cloud?.agenticFS)
    identity.push(volumeBacked(cloud) ? "agenticfs-work-v2" : "agenticfs-v1", cloud.agenticFS);
  if (cloud?.environment) identity.push("environment-v1", cloud.environment.digest);
  if (cloud?.allowedDomains) identity.push(cloud.allowedDomains);
  return {
    ref: createHash("sha256").update(JSON.stringify(identity)).digest("hex"),
    ...(cloud && {
      cloud: {
        ...(volumeBacked(cloud) && { workRoot: "volume" as const }),
        ...(cloud.agenticFS && { storage: "agenticfs" as const }),
        allowInternet: cloud.allowInternet,
        allowedDomains: cloud.allowedDomains,
      },
    }),
  };
}

export function describe(provider: Provider | null) {
  if (!provider) return null;
  const { model, baseURL } = provider;
  const identity: unknown[] = ["default-v1", baseURL, model, Boolean(provider.sandbox)];
  const extensions = profiles(provider);
  if (provider.skills || provider.mcp) identity.push(extensions);
  return {
    model,
    harness: defaultHarness,
    ...(provider.sandbox ? { sandbox: true } : {}),
    ...((provider.skills || provider.mcp) && { extensions }),
    ...binding(identity, provider.cloud),
  };
}

function unique(names: string[]) {
  return new Set(names).size === names.length;
}

const grant = z.strictObject({
  skills: z.array(skillProfile.shape.name).min(1).max(16).refine(unique).optional(),
  mcp: z.array(mcpProfile.shape.name).min(1).max(8).refine(unique).optional(),
});
function profiles({ skills, mcp }: Pick<Provider, "skills" | "mcp">) {
  return {
    ...(skills && { skills: skills.map((s) => s.profile) }),
    ...(mcp && { mcp: mcp.map((s) => s.profile) }),
  };
}
function capabilityRegistry(env: NodeJS.ProcessEnv) {
  const servers = mcpDefinitions(env);
  const loadSkill = skillLoader(env.NAVI_SKILLS_DIR);
  return ({ skills, mcp }: z.infer<typeof grant>) => ({
    skills: skills?.map(loadSkill),
    mcp: mcp?.map((name) => {
      const server = servers.get(name);
      if (!server) throw new Error("Unknown or disabled Agent MCP server");
      return server;
    }),
  });
}
function defaultGrant(raw?: string) {
  try {
    return grant.parse(raw?.trim() ? JSON.parse(raw) : {});
  } catch {
    throw new Error("Invalid NAVI_DEFAULT_CAPABILITIES configuration");
  }
}

const definition = agentProfile
  .extend({
    harness: z.enum(["claude", "codex"]).optional(),
    model: z.string().trim().min(1).max(128),
    instructions: z.string().trim().min(1).max(16000),
    description: agentProfile.shape.description.default(""),
    tools: agentProfile.shape.tools.default([]),
    ...grant.shape,
  })
  .strict();

function definitions(raw?: string) {
  if (!raw?.trim()) return [];
  try {
    const agents = z.array(definition).max(64).parse(JSON.parse(raw));
    if (new Set(agents.map((a) => a.id)).size !== agents.length) throw new Error();
    return agents;
  } catch {
    // Neither raw JSON nor validation details are safe for logs.
    throw new Error("Invalid NAVI_AGENTS configuration");
  }
}

const remoteDefinition = agentProfile
  .pick({ id: true, name: true, description: true })
  .extend({
    version: z.string().trim().min(1).max(64),
    endpoint: z
      .url()
      .max(2048)
      .refine((raw) => {
        const u = new URL(raw);
        return (
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          (u.protocol === "https:" ||
            (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
        );
      }),
    token: z.string().regex(/^[!-~]{16,4096}$/),
  })
  .strict();

function registerExternal(raw: string | undefined, agents: AgentTarget[]) {
  const remotes = new Map<string, { endpoint: string; token: string }>();
  if (!raw?.trim()) return remotes;
  try {
    for (const { version, endpoint, token, ...profile } of z
      .array(remoteDefinition)
      .max(32)
      .parse(JSON.parse(raw))) {
      if (agents.some((a) => a.agent.id === profile.id)) throw Error();
      const { ref } = binding(["navi-task-v1", endpoint, version, profile]);
      agents.push({
        harness: externalHarness,
        model: version,
        ref,
        agent: { ...profile, tools: [] },
      });
      remotes.set(ref, { endpoint, token });
    }
  } catch {
    throw Error("Invalid NAVI_EXTERNAL_AGENTS configuration");
  }
  return remotes;
}

export function loadRegistry(env: NodeJS.ProcessEnv = environment()) {
  const cloud = parseSandbox(env);
  const current = buildRegistry(env, cloud);
  if (!cloud?.agenticFS) return current;
  // Only previously pinned sessions may resolve the split layout. Never advertise
  // these bindings as options for new sessions or rewrite linked Git worktrees.
  const old = buildRegistry(env, { ...cloud, legacyVolume: true });
  const split = [
    old.capabilities.target,
    ...old.capabilities.agents,
    ...(old.capabilities.continuations ?? []),
  ]
    .filter((t) => !!t?.cloud?.storage)
    .filter((t) => t !== null);
  const continuations = [...(current.capabilities.continuations ?? []), ...split];
  return {
    ...current,
    capabilities: { ...current.capabilities, continuations },
    resolve: (request: NonNullable<Target>) => current.resolve(request) ?? old.resolve(request),
    resolveBound: (request: Pick<SandboxRequest, "target" | "sandboxScope">) =>
      current.resolveBound(request) ?? old.resolveBound(request),
    resolveSandbox: (request: SandboxRequest) =>
      current.resolveSandbox(request) ?? old.resolveSandbox(request),
  };
}

function buildRegistry(env: NodeJS.ProcessEnv, cloud: E2BConfig | undefined) {
  const provider = parseProvider(env);
  const githubSessions = (env.NAVI_GITHUB_SESSIONS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => z.uuid().safeParse(v).success);
  if (provider && env.NAVI_DEFAULT_SANDBOX === "true") {
    provider.sandbox = true;
    provider.cloud = cloud;
    provider.githubSessions = githubSessions;
  }
  const bind = capabilityRegistry(env);
  const grants = defaultGrant(env.NAVI_DEFAULT_CAPABILITIES);
  const active =
    provider && (grants.skills || grants.mcp) ? { ...provider, ...bind(grants) } : provider;
  if (!provider && (grants.skills || grants.mcp))
    throw new Error("Default capabilities require a configured model");
  const target = describe(active);
  // Existing sessions retain their exact original permissions after first enabling extensions.
  const legacy = active !== provider ? describe(provider) : null;
  const agents: AgentTarget[] = [];
  const providers = new Map<string, Provider>();
  if (active && target) providers.set(target.ref, active);
  if (legacy && provider) providers.set(legacy.ref, provider);
  const configured = definitions(env.NAVI_AGENTS);
  let codex: Provider | null = null;
  if (env.NAVI_CODEX_MODEL || env.NAVI_CODEX_BASE_URL || env.NAVI_CODEX_API_KEY) {
    codex = parseProvider({
      MODEL_NAME: env.NAVI_CODEX_MODEL,
      MODEL_BASE_URL: env.NAVI_CODEX_BASE_URL,
      MODEL_API_KEY: env.NAVI_CODEX_API_KEY,
      MODEL_REASONING_EFFORT: env.NAVI_CODEX_EFFORT,
      MODEL_PRICING: env.NAVI_CODEX_PRICING,
    });
    if (
      !codex ||
      codex.effort === "max" ||
      !new URL(codex.baseURL).pathname.endsWith("/v1") ||
      configured.some((a) => a.id === "codex")
    ) {
      throw new Error("Invalid NAVI_CODEX configuration or duplicate agent id");
    }
  }
  for (const agent of configured) {
    const useCodex = agent.harness === "codex";
    const selected = useCodex
      ? codex && { ...codex, model: agent.model }
      : parseProvider({ ...env, MODEL_NAME: agent.model });
    if (!selected) throw new Error("NAVI_AGENTS requires a valid model endpoint and credential");
    if (agent.model !== (useCodex ? codex : provider)?.model) selected.pricing = undefined;
    if (agent.tools.includes("bash")) selected.cloud = cloud;
    const { skills, mcp, harness, ...base } = agent;
    const bindings = bind({ skills, mcp });
    const declared = { ...base, ...profiles(bindings) };
    const policy = binding(
      useCodex
        ? ["agent-codex-v1", selected.baseURL, selected.effort, declared]
        : ["agent-v1", selected.baseURL, declared],
      selected.cloud,
    );
    agents.push({
      harness: harness === "codex" ? codexHarness : defaultHarness,
      model: agent.model,
      ...policy,
      agent: agentProfile.parse(declared),
    });
    providers.set(policy.ref, { ...selected, agent, githubSessions, ...bindings });
  }
  if (codex) {
    const policy = binding(["codex-isolated-v1", codex.model, codex.baseURL, codex.effort]);
    const agent: z.infer<typeof definition> = {
      model: codex.model,
      instructions: "",
      id: "codex",
      name: "Codex",
      description: "隔离工具 · 数据库历史恢复 · 文件生成与项目修改提案",
      tools: ["save_file"],
    };
    agents.push({
      harness: codexHarness,
      model: codex.model,
      ...policy,
      agent: agentProfile.parse(agent),
    });
    providers.set(policy.ref, { ...codex, agent });
  }
  const remotes = registerExternal(env.NAVI_EXTERNAL_AGENTS, agents);
  function resolve(requested: NonNullable<Target>) {
    const active = providers.get(requested.ref);
    const declared = requested.agent
      ? agents.find((a) => a.ref === requested.ref)
      : legacy?.ref === requested.ref
        ? legacy
        : target;
    return active && declared && matchesTarget(requested, declared) ? active : null;
  }
  const scope = cloud && sandboxScope(cloud);
  return {
    capabilities: { target, agents, ...(legacy && { continuations: [legacy] }) },
    resolve,
    resolveExternal(requested: NonNullable<Target>) {
      const declared = agents.find((a) => a.ref === requested.ref);
      return declared && matchesTarget(requested, declared)
        ? remotes.get(requested.ref)
        : undefined;
    },
    sandboxScope: scope,
    storageScope: cloud && storageScope(cloud, env.SANDBOX_STORAGE_ID),
    resolveBound(request: Pick<SandboxRequest, "target" | "sandboxScope">) {
      if (!request.sandboxScope || request.sandboxScope !== scope) return;
      return resolve(request.target)?.cloud;
    },
    resolveSandbox(request: SandboxRequest) {
      if (!request.target.cloud || !allowsSandboxAction(scope, request)) return;
      if (request.sandboxScope && request.action !== "resume") return cloud;
      return resolve(request.target)?.cloud;
    },
  };
}
