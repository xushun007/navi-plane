import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { execute } from "../../apps/control-plane/src/modules/runs/execute.ts";
import { bodyLimit, type Target } from "../../packages/protocol/src/index.ts";

const store = vi.hoisted(() => ({
  loadInput: vi.fn(
    async (): Promise<{ sessionId: string; target: Target }> => ({
      sessionId: "session",
      target: null,
    }),
  ),
  dispatch: vi.fn(async () => ({ runtimeId: "node", endpoint: "http://agent" })),
  append: vi.fn(async () => [{}]),
  renew: vi.fn(async () => true),
  succeed: vi.fn(async () => true),
  finish: vi.fn(),
}));
vi.mock("../../apps/control-plane/src/storage.ts", () => store);
vi.mock("../../apps/control-plane/src/modules/scheduling/registry.ts", () => ({
  headers: {},
  candidatesFor: async () => [],
}));

type Logger = Parameters<typeof execute>[1];
const Fastify: () => { log: Logger } = createRequire(
  new URL("../../apps/control-plane/package.json", import.meta.url),
)("fastify");
const log = Fastify().log;
const info = vi.spyOn(log, "info");
const warn = vi.spyOn(log, "warn");
const lease = { id: "run", fence: "1" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("RUN_IDLE_TIMEOUT_MS", "3000");
  vi.stubEnv("RUN_TOTAL_TIMEOUT_MS", "7000");
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function start() {
  const { execute, cancel } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => {
    signal?.addEventListener("abort", () => void writer.abort(signal.reason));
    return new Response(stream.readable);
  });
  const task = execute(lease, log);
  await vi.advanceTimersByTimeAsync(0);
  return {
    task,
    cancel: () => cancel(lease.id),
    write: (data: string) => writer.write(new TextEncoder().encode(data)),
  };
}

it("resets idle time on valid events only, preserving the total deadline", async () => {
  const run = await start();
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(2000);
    await run.write('{"type":"thinking.delta","text":"x"}\n');
  }
  await vi.advanceTimersByTimeAsync(1000);
  await run.task;
  expect(info).toHaveBeenCalledWith(
    expect.objectContaining({
      discoveryMs: 0,
      preflightMs: 0,
      dispatchMs: 0,
      reservations: 1,
      reserved: true,
    }),
    "run.schedule",
  );
  expect(info).toHaveBeenCalledWith(
    expect.objectContaining({ stage: "stream", executionMs: 7000 }),
    "run.execution",
  );
  expect(store.append).toHaveBeenCalledTimes(3);
  expect(store.renew).toHaveBeenCalledTimes(3);
  expect(warn).toHaveBeenCalledWith(
    { stage: "stream", timeout: "total", timeoutMs: 7000 },
    "run.timeout",
  );
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED", "total_timeout");
  expect(vi.getTimerCount()).toBe(0);
});

it("cuts the stream at the last confirmed lease despite progress and a hung renewal", async () => {
  vi.stubEnv("RUN_TOTAL_TIMEOUT_MS", "0");
  let release!: (value: boolean) => void;
  const blocked = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  store.renew.mockResolvedValueOnce(true).mockImplementationOnce(() => blocked);
  const run = await start();
  for (let i = 0; i < 8; i++) {
    await vi.advanceTimersByTimeAsync(2000);
    await run.write('{"type":"tool.progress"}\n');
  }
  expect(store.renew).toHaveBeenCalledTimes(2);
  expect(store.finish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  await run.task;
  expect(warn).toHaveBeenCalledWith({ stage: "stream" }, "lease.confirmation_timeout");
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED");
  release(true);
  await vi.advanceTimersByTimeAsync(20000);
  expect(store.succeed).not.toHaveBeenCalled();
  expect(store.finish).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not extend the idle deadline for partial bytes", async () => {
  const run = await start();
  await vi.advanceTimersByTimeAsync(2500);
  await run.write('{"type":');
  await vi.advanceTimersByTimeAsync(500);
  await run.task;
  expect(warn).toHaveBeenCalledWith(
    { stage: "stream", timeout: "idle", timeoutMs: 3000 },
    "run.timeout",
  );
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED", "idle_timeout");
  expect(vi.getTimerCount()).toBe(0);
});

it("stops both timers before the terminal database transaction", async () => {
  store.succeed.mockImplementationOnce(async () => {
    expect(vi.getTimerCount()).toBe(2); // Only the renewal interval and lease guard remain.
    return true;
  });
  const run = await start();
  await run.write('{"type":"delta","text":"answer"}\n{"type":"done","publication":null}\n');
  await run.task;
  expect(store.succeed).toHaveBeenCalledOnce();
  expect(store.finish).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["cancel", "lease"])("keeps %s aborts distinct from timeouts", async (source) => {
  const run = await start();
  if (source === "cancel") run.cancel();
  else {
    store.renew.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(2000);
  }
  await run.task;
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ aborted: true }),
    "run.stream_failed",
  );
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["-1", "1.5", "2147483648", "invalid"])(
  "rejects invalid timer delay %s at startup",
  async (value) => {
    vi.stubEnv("RUN_TOTAL_TIMEOUT_MS", value);
    await expect(
      import("../../apps/control-plane/src/modules/runs/run-timeouts.ts"),
    ).rejects.toThrow(/RUN_TOTAL_TIMEOUT_MS/);
  },
);

it("rejects a buffered completion if idle time expired during persistence", async () => {
  store.append.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve([{}]), 3500);
      }),
  );
  const run = await start();
  await run.write('{"type":"delta","text":"answer"}\n{"type":"done","publication":null}\n');
  await vi.advanceTimersByTimeAsync(3500);
  await run.task;
  expect(store.succeed).not.toHaveBeenCalled();
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED", "idle_timeout");
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a progressing tool stream alive beyond 180 seconds without a total budget", async () => {
  vi.stubEnv("RUN_IDLE_TIMEOUT_MS", "300000");
  vi.stubEnv("RUN_TOTAL_TIMEOUT_MS", "0");
  const run = await start();
  for (let i = 0; i < 8; i++) {
    await vi.advanceTimersByTimeAsync(240000);
    await run.write('{"type":"tool.progress"}\n');
  }
  expect(store.finish).not.toHaveBeenCalled();
  expect(store.append).not.toHaveBeenCalled();
  await run.write('{"type":"delta","text":"done"}\n{"type":"done","publication":null}\n');
  await run.task;
  expect(store.succeed).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves long thinking streams and accepts the answer after the old 128000 boundary", async () => {
  const run = await start();
  const events = [
    { type: "thinking.delta", text: "甲".repeat(127995) },
    { type: "thinking.delta", text: "乙".repeat(15) },
    { type: "delta", text: "正文".repeat(64001) },
    { type: "done", publication: null },
  ];
  await run.write(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  await run.task;
  expect(store.append).toHaveBeenCalledTimes(3);
  expect(store.succeed).toHaveBeenCalledOnce();
  expect(store.finish).not.toHaveBeenCalled();
});

it("bounds an unterminated transport frame without accumulating it forever", async () => {
  const run = await start();
  const chunk = "x".repeat(1024 * 1024);
  for (let i = 0; i < bodyLimit / chunk.length; i++) await run.write(chunk);
  await run.write("x");
  await run.task;
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED", "event_too_large");
  expect(store.succeed).not.toHaveBeenCalled();
});

it("streams first text immediately, then flushes on byte size, age and clean completion", async () => {
  const run = await start();
  const delta = (text: string) => `${JSON.stringify({ type: "delta", text })}\n`;
  await run.write(delta("a") + delta("b") + delta("c"));
  await vi.advanceTimersByTimeAsync(49);
  expect(store.append).toHaveBeenCalledTimes(1);
  expect(store.append).toHaveBeenCalledWith(lease, "a", "delta");
  await vi.advanceTimersByTimeAsync(1);
  expect(store.append).toHaveBeenNthCalledWith(2, lease, "bc", "delta");
  const multibyte = "🛠".repeat(1024);
  await run.write(delta(multibyte) + delta("pending"));
  await vi.advanceTimersByTimeAsync(0);
  expect(store.append).toHaveBeenNthCalledWith(3, lease, multibyte, "delta");
  await run.write('{"type":"done","publication":null}\n');
  await run.task;
  expect(store.append).toHaveBeenNthCalledWith(4, lease, "pending", "delta");
  expect(store.append).toHaveBeenCalledBefore(store.succeed);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['{"type":"error","reason":"model"}', "invalid"])(
  "flushes complete events before %s",
  async (end) => {
    const run = await start();
    await run.write(
      '{"type":"thinking.delta","text":"a"}\n{"type":"thinking.delta","text":"b"}\n{"type":"delta","text":"c"}\n{"type":"delta","text":"d"}\n' +
        end +
        "\n",
    );
    await run.task;
    expect(store.append).toHaveBeenNthCalledWith(2, lease, "b", "thinking.delta");
    expect(store.append).toHaveBeenNthCalledWith(3, lease, "c", "delta");
    expect(store.append).toHaveBeenNthCalledWith(4, lease, "d", "delta");
    expect(store.append).toHaveBeenCalledBefore(store.finish);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.each(["cancel", "renew", "write"])(
  "stops buffered writes on %s failure or cancellation",
  async (reason) => {
    const run = await start();
    if (reason === "renew") {
      store.renew.mockResolvedValueOnce(false);
      await vi.advanceTimersByTimeAsync(1990);
    }
    await run.write('{"type":"delta","text":"first"}\n{"type":"delta","text":"pending"}\n');
    await vi.advanceTimersByTimeAsync(0);
    if (reason === "cancel") run.cancel();
    if (reason === "write") store.append.mockRejectedValueOnce(new Error("unavailable"));
    await vi.advanceTimersByTimeAsync(100);
    await run.task;
    expect(store.append).toHaveBeenCalledTimes(reason === "write" ? 2 : 1);
    expect(store.succeed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("persists the last complete deltas before an explicit time budget expires", async () => {
  vi.stubEnv("RUN_TOTAL_TIMEOUT_MS", "20");
  const run = await start();
  await run.write('{"type":"delta","text":"first"}\n{"type":"delta","text":"pending"}\n');
  await vi.advanceTimersByTimeAsync(20);
  await run.task;
  expect(store.append).toHaveBeenNthCalledWith(2, lease, "pending", "delta");
  expect(store.finish).toHaveBeenCalledWith(lease, "INTERRUPTED", "total_timeout");
  expect(vi.getTimerCount()).toBe(0);
});

it.each([null, { format: "thread-v1", ref: "thread:opaque" }])(
  "publishes a workspace with optional adapter state %j",
  async (harnessState) => {
    store.loadInput.mockResolvedValueOnce({
      sessionId: "session",
      target: { ref: "c".repeat(64), model: "fixture" },
    });
    const publication = { workspaceVersion: crypto.randomUUID(), harnessState };
    const run = await start();
    await run.write(
      `{"type":"delta","text":"answer"}\n${JSON.stringify({ type: "done", publication })}\n`,
    );
    await run.task;
    expect(store.succeed).toHaveBeenCalledWith(lease, publication, undefined, undefined);
    expect(store.finish).not.toHaveBeenCalled();
  },
);

it.each([
  ["model", "model_rate_limit", "model_rate_limit"],
  ["model", undefined, "model"],
  ["parse", "model_billing", "parse"],
])(
  "persists only validated model failure details for %s / %s",
  async (reason, modelFailure, expected) => {
    const run = await start();
    await run.write(`${JSON.stringify({ type: "error", reason, modelFailure })}\n`);
    await run.task;
    expect(store.finish).toHaveBeenCalledWith(lease, "FAILED", expected);
    expect(warn).toHaveBeenCalledWith({ reason: expected }, "run.failed");
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(store.succeed).not.toHaveBeenCalled();
  },
);
