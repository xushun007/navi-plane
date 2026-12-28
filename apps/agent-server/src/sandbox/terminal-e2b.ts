import type { TerminalOpen } from "@navi/protocol/internal";
import { loadRegistry } from "../bootstrap/config.ts";
import { openWorkState } from "../workspace/workspace.ts";
import { captureWork } from "./checkpoint.ts";
import { packageEnvironment, volumeBacked } from "./config.ts";
import { adapter, connectTerminal, verifyMount } from "./e2b.ts";
import type { TerminalProvider } from "./terminal.ts";
import type { decodeSnapshot } from "./transfer.ts";

export class WorkConflict extends Error {}
export class UnconfirmedPty extends Error {}

// E2B rejects wait() for nonzero exits as well as transport failures.
// Only an actual exit event populates exitCode.
export async function waitForExit(handle: {
  wait(): Promise<unknown>;
  readonly exitCode?: number;
}) {
  try {
    await handle.wait();
  } catch (error) {
    if (handle.exitCode === undefined) throw error;
  }
}

export async function stopPty(
  handle: { wait(): Promise<unknown>; readonly exitCode?: number; disconnect(): Promise<void> },
  kill: () => Promise<unknown>,
) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await kill();
    // Signal delivery alone is not an exit confirmation.
    await Promise.race([
      waitForExit(handle),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UnconfirmedPty()), 10000).unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await handle.disconnect();
  }
}

// A terminal attaches to the live guest. Never restore an old snapshot over it
// or silently replace editor changes that have yet to reach the guest.
export function verifyWork(
  saved: ReturnType<typeof decodeSnapshot>,
  live: ReturnType<typeof decodeSnapshot>,
) {
  const files = new Map(live.files);
  const folders = new Set(live.directories);
  if (
    saved.files.some(([path, content]) => files.get(path) !== content) ||
    saved.directories.some((path) => !folders.has(path))
  )
    throw new WorkConflict();
}

export const openTerminal: TerminalProvider = async (request: TerminalOpen, output, signal) => {
  const config = loadRegistry().resolveBound(request);
  if (!config) throw new Error("Target unavailable");
  const direct = volumeBacked(config);
  const work = direct
    ? undefined
    : await openWorkState({ ...request, action: "list" }, { allowEmpty: true });
  if (!direct && !work) throw new WorkConflict();
  const sandbox = await connectTerminal(config, request.sessionId, request.id);
  const guest = adapter(sandbox, undefined, true, config);
  const capture = () => captureWork(guest, signal);
  if (work) verifyWork(work.state, await capture());
  signal.throwIfAborted();
  const handle = await sandbox.pty
    .create({
      user: "user",
      cwd: "/work",
      cols: 80,
      rows: 24,
      onData: output,
      timeoutMs: 0,
      requestTimeoutMs: 15000,
      envs: { ...packageEnvironment(config), HISTFILE: "/dev/null" },
    })
    .catch(() => {
      throw new UnconfirmedPty();
    });
  const options = { requestTimeoutMs: 10000, signal };
  return {
    direct,
    idleSeconds: config.idleSeconds,
    renew: () => guest.renew(config.idleSeconds, signal),
    input: (data) => sandbox.pty.sendInput(handle.pid, Buffer.from(data), options),
    resize: (cols, rows) => sandbox.pty.resize(handle.pid, { cols, rows }, options),
    async checkpoint() {
      if (work) {
        Object.assign(work.state, await capture());
        return work.save();
      }
      // Explicit offline copy only. It never participates in volume restoration.
      await verifyMount(config, guest, request.sessionId);
      const point = await openWorkState(
        { ...request, workspaceVersion: null, workCheckpoint: null, action: "list" },
        { allowEmpty: true },
      );
      if (!point) throw new WorkConflict();
      Object.assign(point.state, await captureWork(guest, signal, undefined, true));
      return point.save();
    },
    wait: () => waitForExit(handle),
    stop: () => stopPty(handle, () => sandbox.pty.kill(handle.pid, { requestTimeoutMs: 10000 })),
  };
};
