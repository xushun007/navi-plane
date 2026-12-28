import { createHash, randomUUID } from "node:crypto";
import type { Step } from "@navi/protocol/public";
import { z } from "zod";
import { SandboxFailure } from "./failure.ts";
import type { Guest } from "./session.ts";

const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/);
const script = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((s) => !s.includes("\0"));
const definition = z.strictObject({ id: label, version: label, prepare: script, check: script });

export function parseEnvironment(raw?: string) {
  if (!raw?.trim()) return;
  try {
    const spec = definition.parse(JSON.parse(raw));
    const digest = createHash("sha256").update(JSON.stringify(spec)).digest("hex");
    return Object.freeze({ ...spec, digest });
  } catch {
    throw Error("Invalid SANDBOX_ENVIRONMENT definition");
  }
}
export type EnvironmentDefinition = NonNullable<ReturnType<typeof parseEnvironment>>;

// Exit 10 explicitly requests installation. A broken probe never implies permission to install.
export async function ensureEnvironment(
  definition: EnvironmentDefinition,
  guest: Guest,
  signal: AbortSignal,
  report?: (step: Step) => void,
  baseCommit?: string,
  progress?: () => void,
) {
  const id = randomUUID();
  const name = `${definition.id}@${definition.version}`;
  const instance =
    guest.info && createHash("sha256").update(guest.info.id).digest("hex").slice(0, 16);
  let stage: "check" | "prepare" | "verify" = "check";
  let pending = false;
  function publish(
    state: "running" | "ready" | "failed" | "cancelled" | "unknown",
    exitCode?: number,
  ) {
    report?.({
      id,
      name,
      tool: "environment",
      status: state === "ready" ? "success" : state === "running" ? "running" : "failed",
      environment: { stage, state, digest: definition.digest, instance, baseCommit },
      exitCode,
    });
  }
  async function run(next: typeof stage, command: string) {
    signal.throwIfAborted();
    stage = next;
    publish("running");
    signal.throwIfAborted();
    pending = true;
    // Only operator-defined scripts, never interpolate repository, prompt, or host variables.
    const result = await guest.run(
      `/usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent /bin/sh -ec '${command.replaceAll("'", "'\\''")}'`,
      { signal, cwd: "/", user: "user", timeoutMs: 0, limit: 1048576, progress },
    );
    pending = false;
    signal.throwIfAborted();
    return result.exitCode;
  }
  let code: number;
  try {
    code = await run("check", definition.check);
    // A disconnected install may still be running. Never replay on a reconnected guest.
    if (code === 10 && !guest.reused) {
      code = await run("prepare", definition.prepare);
      if (code === 0) code = await run("verify", definition.check);
    }
  } catch {
    publish(signal.aborted ? "cancelled" : "unknown");
    throw new SandboxFailure(pending ? "environment_unknown" : "environment");
  }
  publish(code === 0 ? "ready" : "failed", code);
  if (code !== 0) throw new SandboxFailure("environment");
}
