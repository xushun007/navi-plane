import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import {
  type AgentTarget,
  agentProfile,
  defaultHarness,
  matchesTarget,
  type Target,
} from "@navi/protocol/public";
import { z } from "zod";
import { rates } from "../harness/claude/usage.ts";
import { type E2BConfig, parseSandbox, sandboxEnvironment } from "../sandbox/config.ts";

const reasoningEffort = z.enum(["low", "medium", "high", "xhigh", "max"]);

export interface Provider {
  effort?: z.infer<typeof reasoningEffort>;
  sandbox?: boolean;
  cloud?: E2BConfig;
  githubSessions?: string[];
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
  if (
    ["MODEL_NAME", "MODEL_API_KEY", "MODEL_BASE_URL"].some(
      (name) => process.env[name] !== undefined,
    )
  )
    return process.env;
  try {
    const env = parseEnv(readFileSync(new URL("../../../../.env", import.meta.url), "utf8"));
    return {
      ...sandboxEnvironment(env, process.env),
      MODEL_REASONING_EFFORT: process.env.MODEL_REASONING_EFFORT ?? env.MODEL_REASONING_EFFORT,
      NAVI_DEFAULT_SANDBOX: process.env.NAVI_DEFAULT_SANDBOX ?? env.NAVI_DEFAULT_SANDBOX,
      NAVI_GITHUB_SESSIONS: process.env.NAVI_GITHUB_SESSIONS ?? env.NAVI_GITHUB_SESSIONS,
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
  if (cloud?.agenticFS) identity.push("agenticfs-v1", cloud.agenticFS);
  if (cloud?.allowedDomains) identity.push(cloud.allowedDomains);
  return {
    ref: createHash("sha256").update(JSON.stringify(identity)).digest("hex"),
    ...(cloud && {
      cloud: {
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
  return {
    model,
    harness: defaultHarness,
    ...(provider.sandbox ? { sandbox: true } : {}),
    ...binding(["default-v1", baseURL, model, Boolean(provider.sandbox)], provider.cloud),
  };
}

const definition = agentProfile
  .extend({
    model: z.string().trim().min(1).max(128),
    instructions: z.string().trim().min(1).max(16000),
    description: agentProfile.shape.description.default(""),
    tools: agentProfile.shape.tools.default([]),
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

export function loadRegistry(env: NodeJS.ProcessEnv = environment()) {
  const provider = parseProvider(env);
  const cloud = parseSandbox(env);
  const githubSessions = (env.NAVI_GITHUB_SESSIONS ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => z.uuid().safeParse(v).success);
  if (provider && env.NAVI_DEFAULT_SANDBOX === "true") {
    provider.sandbox = true;
    provider.cloud = cloud;
    provider.githubSessions = githubSessions;
  }
  const target = describe(provider);
  const agents: AgentTarget[] = [];
  const providers = new Map<string, Provider>();
  if (provider && target) providers.set(target.ref, provider);
  for (const agent of definitions(env.NAVI_AGENTS)) {
    const selected = parseProvider({ ...env, MODEL_NAME: agent.model });
    if (!selected) throw new Error("NAVI_AGENTS requires a valid model endpoint and credential");
    if (agent.model !== provider?.model) selected.pricing = undefined;
    if (agent.tools.includes("bash")) selected.cloud = cloud;
    const policy = binding(["agent-v1", selected.baseURL, agent], selected.cloud);
    agents.push({
      harness: defaultHarness,
      model: agent.model,
      ...policy,
      agent: agentProfile.parse(agent),
    });
    providers.set(policy.ref, { ...selected, agent, githubSessions });
  }
  return {
    capabilities: { target, agents },
    resolve(requested: NonNullable<Target>) {
      const active = providers.get(requested.ref);
      const declared = requested.agent ? agents.find((a) => a.ref === requested.ref) : target;
      return active && declared && matchesTarget(requested, declared) ? active : null;
    },
  };
}
