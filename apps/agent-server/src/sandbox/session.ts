import type { z } from "zod";
import type { shellState } from "../workspace/work-file.ts";
import type { E2BConfig } from "./config.ts";
import { createE2B } from "./e2b.ts";
import { SandboxFailure } from "./failure.ts";
import { captureCommand, decodeSnapshot, restoreCommand } from "./transfer.ts";

type State = z.infer<typeof shellState>;
type Output = { stdout: string; stderr: string; exitCode: number };
type Options = {
  signal: AbortSignal;
  cwd: string;
  user: "root" | "user";
  timeoutMs: number;
  limit: number;
  progress?: () => void;
};
export interface Guest {
  renew(seconds: number, signal: AbortSignal): Promise<void>;
  upload(data: string, signal: AbortSignal): Promise<void>;
  run(command: string, options: Options): Promise<Output>;
  close(): Promise<void>;
}
function clip(text: string) {
  return text.length > 8192 ? `${text.slice(0, 8192)}\n[truncated]` : text;
}
let active = 0;

// A guest belongs to just one SDK attempt. Only the platform checkpoint survives it.
// The shell serializes commands. Never reuse a guest after a failed command or commit.
export function cloudSession(config: E2BConfig, parent: AbortSignal, create = createE2B) {
  let guest: Guest | undefined;
  const lifetime = new AbortController();
  const runSignal = AbortSignal.any([parent, lifetime.signal]);
  let expiresAt = 0;
  // TTL bounds orphan cost. Renewals never count as model or tool progress.
  function keepAlive(current: Guest, expiry: AbortController, signal: AbortSignal) {
    let timer: NodeJS.Timeout;
    async function renew() {
      if (signal.aborted) return;
      const next = Date.now() + config.idleSeconds * 1000;
      await current.renew(config.idleSeconds, signal);
      if (signal.aborted) return;
      expiresAt = next;
      timer = setTimeout(() => void renew().catch(() => expiry.abort()), config.idleSeconds * 500);
      timer.unref();
    }
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return renew();
  }
  let pending: Promise<unknown> | undefined;
  async function reset() {
    const current = guest;
    if (!current) return;
    guest = undefined;
    try {
      await current.close();
    } catch {
      process.emitWarning("Cloud sandbox release unconfirmed. Provider expiry still applies.");
    } finally {
      active--;
    }
  }
  async function execute(
    command: string,
    state: State,
    attachments: [string, string][],
    progress?: () => void,
  ) {
    const expiry = new AbortController();
    const signal = AbortSignal.any([runSignal, expiry.signal]);
    signal.throwIfAborted();
    let phase: SandboxFailure["reason"] = "create";
    const common = { signal, user: "user" as const, cwd: "/", limit: 65536, timeoutMs: 30000 };
    try {
      if (guest && Date.now() >= expiresAt) await reset();
      signal.throwIfAborted();
      if (guest) {
        phase = "execute";
        await keepAlive(guest, expiry, signal);
      } else {
        if (active >= config.maxConcurrent) throw new SandboxFailure("capacity");
        active++;
        // Let creation settle even on cancellation so any allocated guest can be released.
        try {
          guest = await create(config);
        } catch (error) {
          active--;
          if (error instanceof SandboxFailure) throw error;
          throw new SandboxFailure("create");
        }
        signal.throwIfAborted();
        phase = "restore";
        await keepAlive(guest, expiry, signal);
        await guest.upload(JSON.stringify({ ...state, attachments }), signal);
        const init = await guest.run(restoreCommand(), { ...common, user: "root" });
        if (init.exitCode !== 0) throw new SandboxFailure(phase);
      }
      phase = "execute";
      signal.throwIfAborted();

      const output = await guest.run(command, {
        ...common,
        cwd: "/work",
        timeoutMs: 0,
        limit: 1048576,
        progress,
      });
      signal.throwIfAborted();
      const result = {
        stdout: clip(output.stdout),
        stderr: clip(output.stderr),
        exitCode: output.exitCode,
      };
      if (output.exitCode !== 0) {
        await reset();
        return { ...result, state };
      }
      phase = "capture";
      const captured = await guest.run(captureCommand(), { ...common, limit: 4194304 });
      signal.throwIfAborted();
      if (captured.exitCode !== 0) throw new SandboxFailure(phase);
      return { ...result, state: decodeSnapshot(captured.stdout) };
    } catch (error) {
      expiry.abort();
      await reset();
      runSignal.throwIfAborted();
      throw error instanceof SandboxFailure ? error : new SandboxFailure(phase);
    } finally {
      expiry.abort();
    }
  }
  return {
    run(...args: Parameters<typeof execute>) {
      const task = execute(...args);
      pending = task.catch(() => {});
      return task;
    },
    reset,
    async close() {
      lifetime.abort();
      await pending;
      await reset();
    },
  };
}
export type CloudSession = ReturnType<typeof cloudSession>;
