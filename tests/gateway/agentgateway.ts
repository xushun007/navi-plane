import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

export async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

export async function gateway(upstream: URL, key: string) {
  const live = [
    "https://api.deepseek.com/anthropic",
    "https://opencode.ai/inference/anthropic",
  ].includes(upstream.href);
  if (!live && !/^http:\/\/127\.0\.0\.1:\d+\/anthropic$/.test(upstream.href))
    throw new Error("Unexpected gateway destination");
  if (!/^[a-zA-Z0-9_.-]+$/.test(key)) throw new Error("Unsupported test credential format");
  const reservation = createServer();
  const port = await listen(reservation);
  await reservation[Symbol.asyncDispose]();
  const clientKey = randomUUID();
  const local = "127.0.0.1:0";
  const config = {
    config: { adminAddr: local, statsAddr: local, readinessAddr: local },
    gateways: { default: { port, bindAddress: "127.0.0.1" } },
    routes: [
      {
        matches: [
          {
            method: "POST",
            path: { exact: `${upstream.pathname}/v1/messages` },
            headers: [{ name: "x-api-key", value: { exact: "$CLIENT_KEY" } }],
          },
        ],
        policies: {
          urlRewrite: { authority: { full: upstream.host } },
          requestHeaderModifier: {
            remove: ["authorization"],
            set: { "x-api-key": "$UPSTREAM_KEY" },
          },
          ai: { routes: { "*": "passthrough" } },
        },
        backends: [
          {
            ai: {
              name: "probe",
              provider: { anthropic: {} },
              hostOverride: live ? `${upstream.hostname}:443` : upstream.host,
              ...(live && { policies: { backendTLS: {} } }),
            },
          },
        ],
      },
    ],
  };
  const child = spawn(
    process.env.AGENTGATEWAY_BIN || "agentgateway",
    ["-c", JSON.stringify(config)],
    {
      stdio: "ignore",
      env: { CLIENT_KEY: clientKey, UPSTREAM_KEY: key },
    },
  );
  let exited = false;
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => {
      exited = true;
      resolve();
    }),
  );
  async function close() {
    if (!exited) child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  }
  const baseURL = `http://127.0.0.1:${port}${upstream.pathname}`;
  try {
    await once(child, "spawn");
    for (let i = 0; i < 100 && !exited; i++) {
      const probe = await fetch(`${baseURL}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": "invalid" },
        signal: AbortSignal.timeout(500),
      }).catch(() => null);
      if (probe) {
        await probe.body?.cancel();
        if (probe.status !== 404)
          throw new Error("Gateway accepted unexpected credentials or route");
        return { baseURL, key: clientKey, close };
      }
      await delay(50);
    }
    throw new Error("Gateway startup failed. Check AGENTGATEWAY_BIN and version 1.8.1");
  } catch (error) {
    await close();
    throw error;
  }
}
