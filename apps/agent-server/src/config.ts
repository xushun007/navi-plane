import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { rates } from "./usage.ts";

export interface Provider {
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
  return { key, model, pricing: rates(env.MODEL_PRICING), baseURL: url.href.replace(/\/+$/, "") };
}

// Never combine an endpoint override with credentials from another source.
export function loadProvider() {
  if (
    ["MODEL_NAME", "MODEL_API_KEY", "MODEL_BASE_URL"].some(
      (name) => process.env[name] !== undefined,
    )
  )
    return parseProvider(process.env);
  try {
    return parseProvider(parseEnv(readFileSync(new URL("../../../.env", import.meta.url), "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
export function describe(provider: Provider | null) {
  if (!provider) return null;
  const { model, baseURL } = provider;
  return {
    model,
    ref: createHash("sha256")
      .update(JSON.stringify([baseURL, model]))
      .digest("hex"),
  };
}
