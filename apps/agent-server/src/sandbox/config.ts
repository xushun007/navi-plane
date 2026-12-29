import { createHash, createHmac } from "node:crypto";
import { defaultSandboxRetentionSeconds, type SandboxRequest } from "@navi/protocol/internal";
import { z } from "zod";
import { type AgenticFS, parseStorage } from "./agenticfs.ts";
import { type EnvironmentDefinition, parseEnvironment } from "./environment.ts";

const hostname = z.hostname().transform((host) => host.toLowerCase());
const origin = z
  .string()
  .regex(/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/i)
  .refine((url) => URL.canParse(url) && hostname.safeParse(new URL(url).hostname).success)
  .transform((url) => new URL(url).origin);

const config = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .regex(/^[\x21-\x7e]+$/),
  apiUrl: origin,
  domain: hostname,
  template: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .regex(/^[\w.\-/:]+$/),
  idleSeconds: z.coerce.number().int().min(300).max(86400),
  retentionSeconds: z.coerce.number().int().min(300).max(604800).optional(),
  maxConcurrent: z.coerce.number().int().positive().safe(),
  allowedDomains: z
    .array(hostname.refine((name) => /\.[a-z]{2,}$/.test(name) && !name.endsWith(".localhost")))
    .min(1)
    .max(64)
    .transform((names) => [...new Set(names)].sort())
    .optional(),
  allowInternet: z.enum(["true", "false"]).transform((v) => v === "true"),
});

export type E2BConfig = z.infer<typeof config> & {
  environment?: EnvironmentDefinition;
  agenticFS?: AgenticFS;
  legacyVolume?: true;
};

export function volumeBacked(config?: E2BConfig) {
  return !!config?.agenticFS && !config.legacyVolume;
}
export function volumePath(config: E2BConfig) {
  return config.legacyVolume ? ("/mnt/data" as const) : ("/work" as const);
}

// Internal routing only. An unrelated account can report "not found" for a live guest.
export function sandboxScope(config: E2BConfig) {
  return createHmac("sha256", config.apiKey)
    .update(JSON.stringify(["e2b-v1", config.apiUrl, config.domain]))
    .digest("hex");
}

// Unscoped legacy records can only be inspected to recover ownership.
export function allowsSandboxAction(
  scope: string | undefined,
  request: Pick<SandboxRequest, "action" | "sandboxScope">,
) {
  return (
    !!scope &&
    (request.sandboxScope === undefined
      ? request.action === "inspect"
      : request.sandboxScope === scope)
  );
}

// A deployment may attest the same physical volume across key rotations.
// Without that declaration only the original credential can remount.
export function storageScope(config: E2BConfig, identity?: string) {
  const storage = config.agenticFS;
  if (!storage) return;
  if (identity === undefined) return sandboxScope(config);
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(identity)) throw Error("Invalid SANDBOX_STORAGE_ID");
  const resource = "volume" in storage ? storage.volume : storage.accessPoint;
  return createHash("sha256")
    .update(JSON.stringify(["agenticfs-v1", config.apiUrl, config.domain, identity, resource]))
    .digest("hex");
}

// An override must never redirect credentials loaded from a different source.
export function sandboxEnvironment(file: NodeJS.ProcessEnv, processEnv: NodeJS.ProcessEnv) {
  const settings = Object.entries(processEnv).filter(([name]) => name.startsWith("SANDBOX_"));
  if (!settings.length) return file;
  return Object.fromEntries([
    ...Object.entries(file).filter(([name]) => !name.startsWith("SANDBOX_")),
    ...settings,
  ]);
}

export function parseSandbox(env: NodeJS.ProcessEnv): E2BConfig | undefined {
  const engine = env.SANDBOX_PROVIDER?.trim() || "just-bash";
  if (engine === "just-bash") {
    if (env.SANDBOX_ENVIRONMENT?.trim()) throw Error("SANDBOX_ENVIRONMENT requires e2b");
    return;
  }
  if (engine !== "e2b") throw new Error("Invalid SANDBOX_PROVIDER");
  const result = config.safeParse({
    apiKey: env.SANDBOX_API_KEY,
    apiUrl: env.SANDBOX_API_URL?.trim(),
    domain: env.SANDBOX_DOMAIN?.trim(),
    template: env.SANDBOX_TEMPLATE ?? "code-interpreter-v1",
    idleSeconds: env.SANDBOX_IDLE_TIMEOUT_SECONDS ?? 1800,
    retentionSeconds: env.SANDBOX_RETENTION_SECONDS ?? defaultSandboxRetentionSeconds,
    maxConcurrent: env.SANDBOX_MAX_CONCURRENT ?? 3,
    allowedDomains: env.SANDBOX_ALLOWED_DOMAINS?.trim()
      ? env.SANDBOX_ALLOWED_DOMAINS.split(",").map((item) => item.trim())
      : undefined,
    allowInternet: env.SANDBOX_ALLOW_INTERNET ?? "false",
  });
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path[0]).join(", ");
    throw new Error(`Invalid E2B sandbox configuration (${fields})`);
  }
  if ((result.data.retentionSeconds ?? defaultSandboxRetentionSeconds) <= result.data.idleSeconds)
    throw new Error("Invalid E2B sandbox configuration (retentionSeconds)");
  if (result.data.allowedDomains && result.data.allowInternet)
    throw new Error("Choose SANDBOX_ALLOWED_DOMAINS or SANDBOX_ALLOW_INTERNET");
  const agenticFS = parseStorage(env, result.data.domain);
  const environment = parseEnvironment(env.SANDBOX_ENVIRONMENT);
  return { ...result.data, ...(agenticFS && { agenticFS }), ...(environment && { environment }) };
}

// Images can point at regional mirrors outside the selected network policy.
export function packageEnvironment({ allowedDomains }: E2BConfig): Record<string, string> {
  return {
    ...(allowedDomains?.includes("registry.npmjs.org") && {
      npm_config_registry: "https://registry.npmjs.org/",
    }),
    ...(allowedDomains?.includes("pypi.org") &&
      allowedDomains.includes("files.pythonhosted.org") && {
        PIP_INDEX_URL: "https://pypi.org/simple",
      }),
  };
}
