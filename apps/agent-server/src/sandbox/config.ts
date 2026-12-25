import { z } from "zod";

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
  allowInternet: z.enum(["true", "false"]).transform((v) => v === "true"),
});

export type E2BConfig = z.infer<typeof config>;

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
  if (engine === "just-bash") return;
  if (engine !== "e2b") throw new Error("Invalid SANDBOX_PROVIDER");
  const result = config.safeParse({
    apiKey: env.SANDBOX_API_KEY,
    apiUrl: env.SANDBOX_API_URL?.trim(),
    domain: env.SANDBOX_DOMAIN?.trim(),
    template: env.SANDBOX_TEMPLATE ?? "code-interpreter-v1",
    idleSeconds: env.SANDBOX_IDLE_TIMEOUT_SECONDS ?? 1800,
    retentionSeconds: env.SANDBOX_RETENTION_SECONDS ?? 604800,
    maxConcurrent: env.SANDBOX_MAX_CONCURRENT ?? 3,
    allowInternet: env.SANDBOX_ALLOW_INTERNET ?? "false",
  });
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path[0]).join(", ");
    throw new Error(`Invalid E2B sandbox configuration (${fields})`);
  }
  if ((result.data.retentionSeconds ?? 604800) <= result.data.idleSeconds)
    throw new Error("Invalid E2B sandbox configuration (retentionSeconds)");
  return result.data;
}
