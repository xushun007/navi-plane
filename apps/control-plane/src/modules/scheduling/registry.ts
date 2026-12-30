import { runtimeHealth } from "@navi/protocol/internal";
import { matchesTarget, type Target } from "@navi/protocol/public";

import type { NodeInfo } from "../../domain/scheduling.ts";
export const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`,
};

export function addresses(value: string) {
  const list = value.split(",").map((raw) => {
    const url = new URL(raw.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid agent origin");
    if (
      process.env.NODE_ENV === "production" &&
      url.protocol === "http:" &&
      url.hostname !== "127.0.0.1"
    )
      throw Error("Use HTTPS for remote agents");
    return url.origin;
  });
  if (new Set(list).size !== list.length) throw new Error("Duplicate agent origin");
  return list;
}
const endpoints = addresses(
  process.env.AGENT_URLS ?? process.env.AGENT_URL ?? "http://127.0.0.1:4312",
);

async function check(endpoint: string): Promise<NodeInfo | null> {
  try {
    const res = await fetch(`${endpoint}/capabilities`, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const health = runtimeHealth.parse(await res.json());
    return { ...health, endpoint };
  } catch {
    return null;
  }
}

// Concurrent requests share a probe, never a cached health result.
let probing: Promise<(NodeInfo | null)[]> | undefined;
export function probe() {
  probing ??= Promise.all(endpoints.map(check)).finally(() => {
    probing = undefined;
  });
  return probing;
}
export async function agentCapabilities(ref?: string) {
  const nodes = await probe();
  if (!nodes.some(Boolean)) return;
  const profiles = nodes.flatMap((n) => n?.agents ?? []);
  const agents = Array.from(new Map(profiles.map((agent) => [agent.ref, agent])).values());
  const models = nodes.flatMap((n) => (n?.target ? [n.target] : []));
  const defaults = Array.from(new Map(models.map((t) => [t.ref, t])).values());
  const target = ref ? [...defaults, ...agents].find((t) => t.ref === ref) : defaults[0];
  const continuations = nodes.flatMap((n) => n?.continuations ?? []);
  return {
    ...(nodes.some((n) => n?.skillPackages) && { skillPackages: true as const }),
    target: target ?? null,
    agents,
    ...(continuations.length && { continuations }),
    ...(defaults.length > 1 ? { defaults } : {}),
  };
}
let cursor = 0;
export async function candidatesFor(target: Target, sandboxScope?: string) {
  const nodes = (await probe()).filter(
    (n): n is NodeInfo =>
      !!n &&
      (!sandboxScope || n.sandboxScope === sandboxScope) &&
      (!target ||
        matchesTarget(n.target, target) ||
        n.continuations?.some((t) => matchesTarget(t, target)) ||
        Boolean(n.agents?.some((a) => matchesTarget(a, target)))),
  );
  if (!nodes.length) return [];
  const index = cursor++ % nodes.length;
  return nodes.slice(index).concat(nodes.slice(0, index));
}
