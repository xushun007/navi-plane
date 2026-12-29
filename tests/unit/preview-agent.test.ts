import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { E2BConfig } from "../../apps/agent-server/src/sandbox/config.ts";
import { createE2B, e2bAccess } from "../../apps/agent-server/src/sandbox/e2b.ts";
import { lookupPreview, previewSocket } from "../../apps/agent-server/src/sandbox/preview.ts";
import { previewLookup } from "../../packages/protocol/src/internal.ts";

const config: E2BConfig = {
  apiUrl: "https://api.sandbox.test",
  apiKey: "test-key",
  domain: "sandbox.test",
  idleSeconds: 900,
  maxConcurrent: 1,
  template: "test",
  allowInternet: false,
};
const request = previewLookup.parse({
  sandboxScope: "a".repeat(64),
  sessionId: "8d085457-aea4-4a94-92ba-01e51a384f26",
  id: "sb-unit",
  target: { model: "model", ref: "a".repeat(64), sandbox: true, cloud: { allowInternet: false } },
});

function stub(stdout: string) {
  return {
    run: vi.fn(async () => ({ stdout, stderr: "", exitCode: 0 })),
    stream: vi.fn(async (): Promise<never> => {
      throw Error("Unexpected stream");
    }),
  };
}

it("discovers an owned user port and returns no cloud endpoint or credentials", async () => {
  const guest = stub("5173\n");
  expect(await lookupPreview(request, async () => guest)).toEqual({
    state: "ready",
    port: 5173,
  });
  expect(guest.run).toHaveBeenCalledWith(
    expect.stringContaining("/proc/net/"),
    expect.objectContaining({ user: "user", cwd: "/" }),
  );
  const explicit = { ...request, port: 5678 };
  expect(await lookupPreview(explicit, async () => stub("5678"))).toEqual({
    state: "ready",
    port: 5678,
  });
  expect(await lookupPreview(explicit, async () => guest)).toEqual({
    state: "unavailable",
  });
  expect(await lookupPreview(request, async () => stub("0"))).toEqual({ state: "idle" });
});

it("fails closed on reserved ports, provider errors and untrusted diagnostics", async () => {
  for (const port of [80, 918, 49983, 65536])
    expect(previewLookup.safeParse({ ...request, port }).success).toBe(false);
  for (const stdout of ["49983", "secret provider output", "80", "", "3000\n5173"]) {
    expect(await lookupPreview(request, async () => stub(stdout))).toEqual({
      state: "unavailable",
    });
  }
  expect(
    await lookupPreview(request, async () => {
      throw Error("secret token");
    }),
  ).toEqual({ state: "unavailable" });
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Missing port");
  return addr.port;
}

it("never connects, wakes, or renews a guest during discovery and evicts paused bindings", async () => {
  const calls: string[] = [];
  let state = "running";
  const server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    const info = {
      sandboxID: request.id,
      metadata: { naviSession: request.sessionId },
      state,
      cpuCount: 2,
      memoryMB: 2048,
      startedAt: new Date().toISOString(),
      envdVersion: "0.5.1",
    };
    if (req.method === "GET")
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(info));
    else
      res.writeHead(201, { "content-type": "application/json" }).end(
        JSON.stringify({
          ...info,
          envdAccessToken: "envd-secret",
          trafficAccessToken: "traffic-secret",
        }),
      );
  });
  const local = { ...config, apiUrl: `http://127.0.0.1:${await listen(server)}` };
  vi.stubEnv("E2B_SANDBOX_URL", undefined);
  try {
    const access = e2bAccess(local);
    const check = () => access.lookup(request.sessionId, request.id);
    expect(await check()).toBeUndefined();
    await createE2B(local, { sessionId: request.sessionId, report: vi.fn() });
    expect(await check()).toMatchObject({
      run: expect.any(Function),
      stream: expect.any(Function),
    });
    await expect(access.lookup("other", request.id)).rejects.toThrow("ownership");
    await expect(access.connectService("other", request.id)).rejects.toThrow("ownership");
    state = "paused";
    expect(await lookupPreview(request, access.lookup)).toEqual({ state: "paused" });
    state = "running";
    expect(await check()).toBeUndefined();
    expect(calls.filter((c) => !c.startsWith("GET "))).toEqual(["POST /v2/sandboxes"]);
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});

it("queues early binary input, decodes fragmented output and stops the command on disconnect", async () => {
  const server = createServer();
  const ws = new WebSocketServer({ server });
  const port = await listen(server);
  const stop = vi.fn(async () => {});
  const ready = once(server, "ready");
  const echo = async (command: string, output: (data: string) => void) => {
    expect(command).toContain("socket.create_connection");
    expect(command.endsWith(" 5173")).toBe(true);
    await ready;
    return {
      write: async (bytes: Buffer) => {
        const frame = `${bytes.toString("base64")}\n`;
        output(frame.slice(0, 2));
        output(frame.slice(2));
      },
      wait: () => new Promise<void>(() => {}),
      stop,
    };
  };
  ws.on("connection", (client) =>
    previewSocket(client, { ...request, port: 5173 }, async () => ({
      ...stub(""),
      stream: echo,
    })),
  );
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  try {
    await once(client, "open");
    const result = once(client, "message");
    const bytes = Buffer.alloc(65536, 0xff);
    client.send(bytes);
    server.emit("ready");
    expect((await result)[0]).toEqual(bytes);
    client.close();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  } finally {
    client.terminate();
    ws.close();
    server.close();
  }
});

it("closes the private socket if the provider rejects a stream", async () => {
  const server = createServer();
  const ws = new WebSocketServer({ server });
  const port = await listen(server);
  ws.on("connection", (client) =>
    previewSocket(client, { ...request, port: 5173 }, async () => stub("")),
  );
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  try {
    const [code, reason] = await once(client, "close");
    expect(code).toBe(1011);
    expect(reason.length).toBe(0);
  } finally {
    ws.close();
    server.close();
  }
});
