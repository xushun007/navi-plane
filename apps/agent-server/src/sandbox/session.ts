import { randomUUID } from "node:crypto";
import { type SandboxInfo, volumeReply } from "@navi/protocol/internal";
import { previewPort, type Step, type WorkspaceGit } from "@navi/protocol/public";
import type { z } from "zod";
import { type GuestInput, segmented, type shellState } from "../workspace/work-file.ts";
import { captureWork } from "./checkpoint.ts";
import { type E2BConfig, volumeBacked, volumePath } from "./config.ts";
import { type Binding, createE2B, verifyMount } from "./e2b.ts";
import { ensureEnvironment } from "./environment.ts";
import { SandboxFailure } from "./failure.ts";
import { prepareGit, supportsGit } from "./git.ts";
import { systemdCommand } from "./systemd.ts";
import { reconcileCommand, restoreCommand, syncInputsCommand } from "./transfer.ts";
import { volumeCommand } from "./volume-files.ts";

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
  info?: SandboxInfo;
  reused?: boolean;
  renew(seconds: number, signal: AbortSignal): Promise<void>;
  uploadRecords?(
    state: State,
    attachments: GuestInput[],
    signal: AbortSignal,
    path?: string,
  ): Promise<void>;
  downloadRecords?(path: string, signal: AbortSignal, progress?: () => void): Promise<State>;
  upload(data: string, signal: AbortSignal, path?: string): Promise<void>;
  run(command: string, options: Options): Promise<Output>;
  close(): Promise<void>;
}
function clip(text: string) {
  return text.length > 8192 ? `${text.slice(0, 8192)}\n[truncated]` : text;
}
let active = 0;

// A session binding survives a run. Unbound checks use an ephemeral guest.
// Drop the connection on command failure so the next call reconciles /work.
export function cloudSession(
  config: E2BConfig,
  parent: AbortSignal,
  create = createE2B,
  binding?: Binding & {
    reportEnvironment?: (step: Step) => void;
    workspaceGit?: WorkspaceGit;
    authorizeMount?: () => Promise<void>;
  },
) {
  const direct = volumeBacked(config);
  let gitFailed = false;
  let environmentFailed = false;
  let boundId = binding?.id;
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
  // A dropped command stream is not evidence that the process has exited.
  let unconfirmed = false;
  function assertSettled() {
    if (environmentFailed)
      throw new SandboxFailure(unconfirmed ? "environment_unknown" : "environment");
    if (unconfirmed) throw new SandboxFailure("execute");
  }
  async function reset() {
    const current = guest;
    if (!current) return;
    guest = undefined;
    try {
      if (!current.info || current.info.id !== boundId) await current.close();
    } catch {
      process.emitWarning("Cloud sandbox release unconfirmed. Provider expiry still applies.");
    } finally {
      active--;
    }
  }
  async function execute(
    command: string,
    state: State,
    attachments: GuestInput[],
    progress?: () => void,
  ) {
    assertSettled();
    // Catch an explicit request for the reserved path even on legacy targets.
    // This is a diagnostic guard, not a shell security boundary.
    if (!config.legacyVolume && /\/mnt\/data(?![\w.-])/.test(command))
      throw new SandboxFailure("mount_missing");
    if (binding?.workspaceGit && (!supportsGit(config) || gitFailed))
      throw new SandboxFailure("restore");
    if (direct) state = { directories: [], files: [] };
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
        await verifyMount(config, guest, binding?.sessionId);
      } else {
        if (active >= config.maxConcurrent) throw new SandboxFailure("capacity");
        active++;
        try {
          await binding?.authorizeMount?.();
          signal.throwIfAborted();
        } catch (error) {
          active--;
          throw error;
        }
        // Let creation settle even on cancellation so any allocated guest can be released.
        // Until a first mount is bound, even a lost create response can leave
        // an instance with access to the session's persistent directory.
        unconfirmed = !!config.agenticFS && !!binding && !boundId;
        try {
          guest = await create(config, binding && { ...binding, id: boundId });
        } catch (error) {
          active--;
          if (error instanceof SandboxFailure) throw error;
          throw new SandboxFailure("create");
        }
        signal.throwIfAborted();
        phase = "restore";
        await keepAlive(guest, expiry, signal);
        const staging = guest.reused ? `/tmp/navi-${randomUUID()}.json` : undefined;
        const large = segmented(state);
        if (large) {
          if (!guest.uploadRecords) throw new SandboxFailure(phase);
          await guest.uploadRecords(state, attachments, signal, staging);
        } else await guest.upload(JSON.stringify({ ...state, attachments }), signal, staging);
        unconfirmed = !!binding;
        const init = await guest.run(
          direct
            ? syncInputsCommand(staging)
            : staging
              ? reconcileCommand(staging)
              : restoreCommand(),
          {
            ...common,
            user: "root",
            timeoutMs: large ? 0 : common.timeoutMs,
          },
        );
        if (init.exitCode !== 0) throw new SandboxFailure(phase);
        signal.throwIfAborted();
        if (binding && guest.info) {
          binding.report(guest.info);
          boundId = guest.info.id;
        }
        unconfirmed = false;
        if (binding?.workspaceGit) {
          const setup = prepareGit(binding.workspaceGit, volumePath(config));
          unconfirmed = true;
          const checkout = await guest.run(setup, {
            ...common,
            timeoutMs: 0,
            limit: 1048576,
            progress,
          });
          unconfirmed = false;
          signal.throwIfAborted();
          if (checkout.exitCode !== 0) {
            gitFailed = true;
            await reset();
            return {
              exitCode: 1,
              stdout: "",
              stderr:
                "Git workspace unavailable. Command did not run. Check Git, GitHub access, pinned commit and existing checkout. Do not retry or delete files.",
              state,
            };
          }
        }
        if (config.environment) {
          try {
            await ensureEnvironment(
              config.environment,
              guest,
              signal,
              binding?.reportEnvironment,
              binding?.workspaceGit?.baseCommit,
              progress,
            );
          } catch (error) {
            environmentFailed = true;
            unconfirmed = !(error instanceof SandboxFailure && error.reason === "environment");
            throw error;
          }
        }
      }
      phase = "execute";
      signal.throwIfAborted();

      const launch = /^navi-service start ([1-9][0-9]{3,4})$/.exec(command.trim());
      const port = launch ? previewPort.safeParse(Number(launch[1])) : undefined;
      unconfirmed = !!binding;
      const output = await guest.run(port?.success ? systemdCommand("start", port.data) : command, {
        ...common,
        cwd: "/work",
        timeoutMs: 0,
        limit: 1048576,
        progress,
      });
      unconfirmed = false;
      signal.throwIfAborted();
      if (port?.success && output.exitCode === 0 && JSON.parse(output.stdout).state !== "started") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Service not started. Check the launch script and port.",
          state,
        };
      }
      const result = {
        stdout: clip(output.stdout),
        stderr: clip(output.stderr),
        exitCode: output.exitCode,
      };
      if (output.exitCode !== 0) {
        await reset();
        return { ...result, state };
      }
      if (!direct) phase = "capture";
      const next = direct ? state : await captureWork(guest, signal, progress);
      signal.throwIfAborted();
      if (binding && guest.info) {
        await guest.renew(config.idleSeconds, signal);
        expiresAt = Date.now() + config.idleSeconds * 1000;
        binding.report(guest.info);
      }
      return { ...result, state: next };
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
    direct,
    async readText(path: string) {
      await pending;
      assertSettled();
      if (!direct || !config.agenticFS || !guest)
        throw Error("Run Bash to connect /work before publishing");
      const relative = path.replace(/^(?:\/work\/|\.\/)/, "");
      const result = await guest.run(
        volumeCommand(config.agenticFS, relative, "/work", true, binding?.sessionId),
        {
          user: "user",
          cwd: "/",
          limit: 3 * 1024 * 1024,
          timeoutMs: 20000,
          signal: runSignal,
        },
      );
      if (result.exitCode !== 0) throw Error("Cannot read workspace file");
      const file = volumeReply.parse(JSON.parse(result.stdout));
      if (file.state !== "file") throw Error("Missing workspace file");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        Buffer.from(file.content, "base64"),
      );
    },
    run(...args: Parameters<typeof execute>) {
      const task = execute(...args);
      pending = task.catch(() => {});
      return task;
    },
    reset,
    assertSettled,
    async close() {
      lifetime.abort();
      await pending;
      await reset();
    },
  };
}
export type CloudSession = ReturnType<typeof cloudSession>;
