import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  type TerminalProvider,
  terminalSession,
} from "../../apps/agent-server/src/sandbox/terminal.ts";
import {
  stopPty,
  UnconfirmedPty,
  verifyWork,
  WorkConflict,
  waitForExit,
} from "../../apps/agent-server/src/sandbox/terminal-e2b.ts";
import {
  openWorkState,
  prepareWorkspace,
} from "../../apps/agent-server/src/workspace/workspace.ts";
import {
  type TerminalEvent,
  type TerminalOpen,
  terminalEvent,
} from "../../packages/protocol/src/internal.ts";

const request: TerminalOpen = {
  sandboxScope: "a".repeat(64),
  type: "open",
  sessionId: randomUUID(),
  id: "sb-test",
  target: { model: "test", ref: "a".repeat(64), sandbox: true, cloud: { allowInternet: false } },
  workCheckpoint: randomUUID(),
  workspaceVersion: null,
};
function fixture() {
  const wait = new Promise<void>(() => {});
  return {
    idleSeconds: 300,
    renew: vi.fn(async () => {}),
    wait: () => wait,
    input: vi.fn(async (_data: string) => {}),
    resize: vi.fn(async () => {}),
    checkpoint: vi.fn(async () => randomUUID()),
    stop: vi.fn(async () => {}),
  };
}

async function exchange(open: TerminalProvider, messages: unknown[], drop = false) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  server.on("connection", (client) => terminalSession(client, open));
  await once(server, "listening");
  const address = server.address();
  if (typeof address === "string" || !address) throw Error("Missing local port");
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}`);
  const received: TerminalEvent[] = [];
  socket.on("message", (data) => {
    const event = terminalEvent.parse(JSON.parse(data.toString()));
    received.push(event);
    if (drop && event.type === "ready") socket.terminate();
  });
  try {
    await once(socket, "open");
    for (const message of messages) socket.send(JSON.stringify(message));
    await once(socket, "close");
    return received;
  } finally {
    socket.terminate();
    server.close();
  }
}

it("routes validated PTY messages in order and checkpoints on explicit save and close", async () => {
  const pty = fixture();
  const bytes = Buffer.from([255, 0, 7, 8, 9]);
  const messages = await exchange(
    async (input, output) => {
      expect(input).toEqual(request);
      pty.input.mockImplementation(async () => output(bytes));
      return pty;
    },
    [
      request,
      { type: "resize", cols: 100, rows: 40 },
      { type: "input", data: "你好\r" },
      { type: "save" },
      { type: "close" },
    ],
  );
  expect(messages.map((v) => v.type)).toEqual([
    "ready",
    "output",
    "checkpoint",
    "checkpoint",
    "closed",
  ]);
  expect(messages[1]).toEqual({ type: "output", data: bytes.toString("base64") });
  expect(pty.input).toHaveBeenCalledWith("你好\r");
  expect(pty.resize).toHaveBeenCalledWith(100, 40);
  expect(pty.renew).toHaveBeenCalledOnce();
  expect(pty.stop).toHaveBeenCalledOnce();
  expect(pty.stop.mock.invocationCallOrder[0]).toBeLessThan(
    pty.checkpoint.mock.invocationCallOrder[1],
  );
});

it("keeps manual save failures recoverable and redacts exceptions", async () => {
  const pty = fixture();
  pty.checkpoint.mockRejectedValueOnce(Error("secret"));
  const messages = await exchange(
    async () => pty,
    [request, { type: "save" }, { type: "input", data: "pwd\r" }, { type: "close" }],
  );
  expect(messages).toEqual([
    { type: "ready" },
    { type: "error", code: "CHECKPOINT_FAILED" },
    { type: "checkpoint", checkpoint: expect.any(String) },
    { type: "closed" },
  ]);
  expect(pty.input).toHaveBeenCalledOnce();
});

it("rejects invalid opens before connecting and never rebinds an active terminal", async () => {
  const pty = fixture();
  const open = vi.fn(async () => pty);
  expect(await exchange(open, [{ ...request, id: "../guest" }])).toEqual([
    { type: "error", code: "TERMINAL_PROTOCOL" },
    { type: "closed" },
  ]);
  expect(open).not.toHaveBeenCalled();
  const events = await exchange(open, [request, { ...request, id: "other" }]);
  expect(events[1]).toEqual({ type: "error", code: "TERMINAL_PROTOCOL" });
  expect(open).toHaveBeenCalledOnce();
  expect(pty.stop).toHaveBeenCalledOnce();
});

it("tears down the remote shell without saving stale state on internal lease loss", async () => {
  const pty = fixture();
  await exchange(async () => pty, [request], true);
  await vi.waitFor(() => expect(pty.stop).toHaveBeenCalledOnce());
  expect(pty.checkpoint).not.toHaveBeenCalled();
});

it("allows live additions but refuses to overwrite pending workspace edits", () => {
  const saved = { files: [["/work/a", "YQ=="] as [string, string]], directories: [] };
  expect(() =>
    verifyWork(saved, { files: [...saved.files, ["/work/b", ""]], directories: [] }),
  ).not.toThrow();
  expect(() => verifyWork(saved, { files: [["/work/a", "Yg=="]], directories: [] })).toThrow(
    WorkConflict,
  );
});

it("recovers initial terminal files when no Bash checkpoint has succeeded yet", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-pty-"));
  vi.stubEnv("NAVI_DATA_DIR", root);
  try {
    const ref = { sessionId: randomUUID(), workspaceVersion: null };
    const run = await prepareWorkspace(ref);
    await run.discard();
    const list = { ...ref, action: "list" as const, workCheckpoint: null };
    expect(await openWorkState(list)).toBeUndefined();
    const work = await openWorkState(list, { allowEmpty: true });
    if (!work) throw Error("Missing workspace");
    work.state.files.push(["/work/result", "YQ=="]);
    const workCheckpoint = await work.save();
    const next = await openWorkState({ ...list, workCheckpoint });
    expect(next?.state.files).toEqual(work.state.files);
    expect(await openWorkState(list)).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("expires idle terminals despite renewals and saves before notifying the control plane", async () => {
  const pty = fixture();
  pty.idleSeconds = 0.05;
  const events = await exchange(async () => pty, [request]);
  expect(events).toEqual([
    { type: "ready" },
    { type: "error", code: "TERMINAL_IDLE" },
    { type: "checkpoint", checkpoint: expect.any(String) },
    { type: "closed" },
  ]);
  expect(pty.stop).toHaveBeenCalledOnce();
});

it("never publishes a final checkpoint or closed frame after an unconfirmed stop", async () => {
  const pty = fixture();
  pty.stop.mockRejectedValueOnce(Error("private provider error"));
  const events = await exchange(async () => pty, [request, { type: "close" }]);
  expect(events).toEqual([{ type: "ready" }, { type: "error", code: "TERMINAL_STOP_UNKNOWN" }]);
  expect(pty.checkpoint).not.toHaveBeenCalled();
});
it("keeps an unknown PTY creation outcome fenced", async () => {
  expect(
    await exchange(async () => {
      throw new UnconfirmedPty();
    }, [request]),
  ).toEqual([{ type: "error", code: "TERMINAL_STOP_UNKNOWN" }]);
});

it("requires an exit event after kill and distinguishes nonzero exit from lost transport", async () => {
  const wait = vi.fn(async () => {
    throw Error("stream lost");
  });
  const disconnect = vi.fn(async () => {});
  await expect(waitForExit({ wait, exitCode: 137 })).resolves.toBeUndefined();
  await expect(stopPty({ wait, disconnect }, async () => true)).rejects.toThrow("stream lost");
  vi.useFakeTimers();
  try {
    const blocked = stopPty({ wait: () => new Promise(() => {}), disconnect }, async () => true);
    const check = expect(blocked).rejects.toBeInstanceOf(UnconfirmedPty);
    await vi.advanceTimersByTimeAsync(10001);
    await check;
    expect(disconnect).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("does not publish a snapshot when the wait stream and stop both fail", async () => {
  const pty = fixture();
  pty.wait = async () => {
    throw Error("lost");
  };
  pty.stop.mockRejectedValueOnce(Error("kill failed"));
  const events = await exchange(async () => pty, [request]);
  expect(events.at(-1)).toEqual({ type: "error", code: "TERMINAL_STOP_UNKNOWN" });
  expect(pty.checkpoint).not.toHaveBeenCalled();
  expect(events.some((e) => e.type === "closed")).toBe(false);
});
it("checkpoints on a confirmed natural exit before authorizing release", async () => {
  const pty = fixture();
  pty.wait = async () => {};
  expect(await exchange(async () => pty, [request])).toEqual([
    { type: "ready" },
    { type: "checkpoint", checkpoint: expect.any(String) },
    { type: "closed" },
  ]);
  expect(pty.stop).not.toHaveBeenCalled();
});

it("takes a volume copy only when explicitly requested", async () => {
  const pty = { ...fixture(), direct: true };
  const messages = await exchange(async () => pty, [request, { type: "save" }, { type: "close" }]);
  expect(messages[0]).toEqual({ type: "ready", direct: true });
  expect(messages.map((m) => m.type)).toEqual(["ready", "checkpoint", "closed"]);
  expect(pty.checkpoint).toHaveBeenCalledOnce();
});
