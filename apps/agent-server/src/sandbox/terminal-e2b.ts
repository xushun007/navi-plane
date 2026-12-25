import type { TerminalOpen } from "@navi/protocol/internal";
import { loadRegistry } from "../bootstrap/config.ts";
import { openWorkState } from "../workspace/workspace.ts";
import { packageEnvironment } from "./config.ts";
import { adapter, connectTerminal } from "./e2b.ts";
import type { TerminalProvider } from "./terminal.ts";
import { captureCommand, decodeSnapshot } from "./transfer.ts";

export class WorkConflict extends Error {}
export class UnconfirmedPty extends Error {}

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
  const config = loadRegistry().resolve(request.target)?.cloud;
  if (!config) throw new Error("Target unavailable");
  const work = await openWorkState({ ...request, action: "list" }, { allowEmpty: true });
  if (!work) throw new WorkConflict();
  const sandbox = await connectTerminal(config, request.sessionId, request.id);
  const guest = adapter(sandbox, undefined, true, config);
  const capture = async () => {
    const result = await guest.run(captureCommand(), {
      user: "user",
      cwd: "/",
      signal,
      timeoutMs: 30000,
      limit: 4194304,
    });
    if (result.exitCode !== 0) throw new Error("Capture failed");
    return decodeSnapshot(result.stdout);
  };
  verifyWork(work.state, await capture());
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
    idleSeconds: config.idleSeconds,
    renew: () => guest.renew(config.idleSeconds, signal),
    input: (data) => sandbox.pty.sendInput(handle.pid, Buffer.from(data), options),
    resize: (cols, rows) => sandbox.pty.resize(handle.pid, { cols, rows }, options),
    async checkpoint() {
      Object.assign(work.state, await capture());
      return work.save();
    },
    wait: () => handle.wait(),
    async stop() {
      try {
        await sandbox.pty.kill(handle.pid, { requestTimeoutMs: 10000 });
      } finally {
        await handle.disconnect();
      }
    },
  };
};
