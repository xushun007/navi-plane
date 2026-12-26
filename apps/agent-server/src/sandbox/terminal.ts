import { type TerminalEvent, type TerminalOpen, terminalOpen } from "@navi/protocol/internal";
import { terminalClient } from "@navi/protocol/public";
import type { WebSocket } from "ws";
import { openTerminal, TerminalStartUnknown, WorkConflict } from "./terminal-e2b.ts";

interface Pty {
  idleSeconds: number;
  renew(): Promise<void>;
  input(data: string): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  checkpoint(): Promise<string>;
  wait(): Promise<unknown>;
  stop(): Promise<void>;
}
export type TerminalProvider = (
  request: TerminalOpen,
  output: (bytes: Uint8Array) => void,
  signal: AbortSignal,
) => Promise<Pty>;

export function terminalSession(socket: WebSocket, open: TerminalProvider = openTerminal) {
  let pty: Pty | undefined;
  let opening = false;
  let closing = false;
  let exited = false;
  let startUnknown = false;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let queue = Promise.resolve();
  let pending = 0;
  let renewal: NodeJS.Timeout | undefined;
  let idle = setTimeout(() => close("TERMINAL_PROTOCOL"), 10000).unref();
  // A lost internal connection must not continue operating past the PG lease.
  const lease = setTimeout(disconnect, 50000).unref();
  function send(event: TerminalEvent) {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }
  function output(bytes: Uint8Array) {
    if (closing) return;
    idle.refresh();
    for (let i = 0; i < bytes.length; i += 65536) {
      if (socket.bufferedAmount > 1048576) return close("TERMINAL_OVERFLOW");
      send({ type: "output", data: Buffer.from(bytes.subarray(i, i + 65536)).toString("base64") });
    }
  }
  async function checkpoint(current: Pty) {
    try {
      send({ type: "checkpoint", checkpoint: await current.checkpoint() });
    } catch {
      send({ type: "error", code: "CHECKPOINT_FAILED" });
    }
  }
  function disconnect() {
    lifetime.abort();
    close();
  }
  function close(code?: string) {
    if (closing) return;
    closing = true;
    clearTimeout(idle);
    clearTimeout(renewal);
    if (code) send({ type: "error", code });
    void queue.then(async () => {
      let confirmed = !startUnknown;
      if (pty && !exited) {
        try {
          await pty.stop();
        } catch {
          confirmed = exited;
        }
      }
      // "closed" authorizes another writer. Disconnecting the event stream
      // neither proves process exit nor makes a final snapshot safe.
      if (!confirmed) send({ type: "error", code: "TERMINAL_STOP_UNKNOWN" });
      else if (pty && !signal.aborted) await checkpoint(pty);
      clearTimeout(lease);
      lifetime.abort();
      if (confirmed) send({ type: "closed" });
      socket.close();
    });
  }
  async function renew(current: Pty) {
    if (closing) return;
    try {
      await current.renew();
      if (!closing)
        renewal = setTimeout(() => void renew(current), current.idleSeconds * 500).unref();
    } catch {
      close("TERMINAL_DISCONNECTED");
    }
  }
  async function processMessage(value: unknown) {
    if (signal.aborted) return;
    if (!opening) {
      const parsed = terminalOpen.safeParse(value);
      if (!parsed.success) return close("TERMINAL_PROTOCOL");
      opening = true;
      clearTimeout(idle);
      pty = await open(parsed.data, output, signal);
      if (closing) return;
      idle = setTimeout(() => close("TERMINAL_IDLE"), pty.idleSeconds * 1000).unref();
      void renew(pty);
      void pty.wait().then(
        () => {
          exited = true;
          close();
        },
        () => close("TERMINAL_DISCONNECTED"),
      );
      send({ type: "ready" });
      return;
    }
    const parsed = terminalClient.safeParse(value);
    if (!parsed.success || !pty) return close("TERMINAL_PROTOCOL");
    const event = parsed.data;
    if (event.type === "close") return close();
    if (closing) return;
    if (event.type === "resize") return pty.resize(event.cols, event.rows);
    idle.refresh();
    if (event.type === "input") return pty.input(event.data);
    await checkpoint(pty);
  }
  socket.on("ping", () => lease.refresh());
  socket.once("close", disconnect);
  socket.on("error", disconnect);
  socket.on("message", (data, binary) => {
    if (closing) return;
    if (binary || !Buffer.isBuffer(data)) return close("TERMINAL_PROTOCOL");
    if (++pending > 256) return close("TERMINAL_OVERFLOW");
    queue = queue
      .then(async () => {
        pending--;
        if (closing) return;
        let value: unknown;
        try {
          value = JSON.parse(data.toString());
        } catch {
          return close("TERMINAL_PROTOCOL");
        }
        await processMessage(value);
      })
      .catch((error) => {
        if (error instanceof TerminalStartUnknown) {
          startUnknown = true;
          return close();
        }
        close(
          error instanceof WorkConflict
            ? "WORKSPACE_CONFLICT"
            : pty
              ? "TERMINAL_DISCONNECTED"
              : "TERMINAL_UNAVAILABLE",
        );
      });
  });
}
