import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

export type Mode = "detect" | "passthrough";
export type Governance = {
  directory: string;
  postgres?: { port: number; password: string };
  clients: [string, string];
  tokens: number;
  requests?: number;
};

function governancePolicies({ tokens, requests }: Governance) {
  return {
    apiKey: {
      mode: "strict",
      location: { header: { name: "x-api-key" } },
      keys: ["alice", "bob"].map((name, index) => ({
        key: index === 0 ? "$CLIENT_KEY" : "$SECOND_KEY",
        metadata: { name },
        budgets: [
          { name: "test", limit: { unit: "Tokens", amount: tokens }, onBudgetExceeded: "Block" },
        ],
      })),
    },
    ...(requests && {
      localRateLimit: [
        {
          type: "requests",
          maxTokens: requests,
          tokensPerFill: requests,
          fillInterval: "1h",
          key: "apiKey.name",
        },
      ],
    }),
  };
}

export async function gateway(
  upstream: URL,
  key: string,
  mode: Mode = "passthrough",
  policy?: Governance,
) {
  const live = [
    "https://api.deepseek.com/anthropic",
    "https://opencode.ai/inference/anthropic",
  ].includes(upstream.href);
  if (!live && !/^http:\/\/127\.0\.0\.1:\d+\/anthropic$/.test(upstream.href))
    throw new Error("Unexpected gateway destination");
  if (!/^[a-zA-Z0-9_.-]+$/.test(key)) throw new Error("Unsupported test credential format");
  if (live && policy) throw new Error("Budget experiments require a local provider");
  const reservation = createServer();
  const port = await listen(reservation);
  await reservation[Symbol.asyncDispose]();
  const clientKey = policy?.clients[0] ?? randomUUID();
  const local = "127.0.0.1:0";
  const database = policy?.postgres;
  const config = {
    config: {
      adminAddr: local,
      statsAddr: local,
      readinessAddr: local,
      ...(policy && {
        database: { url: database ? "$BUDGET_URL" : "sqlite://budget.db?mode=rwc" },
      }),
    },
    gateways: { default: { port, bindAddress: "127.0.0.1" } },
    routes: [
      {
        matches: [
          {
            method: "POST",
            path: { exact: `${upstream.pathname}/v1/messages` },
            ...(!policy && { headers: [{ name: "x-api-key", value: { exact: "$CLIENT_KEY" } }] }),
          },
        ],
        policies: {
          ...(policy && governancePolicies(policy)),
          urlRewrite: { authority: { full: upstream.host } },
          requestHeaderModifier: {
            remove: ["authorization"],
            set: { "x-api-key": "$UPSTREAM_KEY" },
          },
          ai: { routes: { "*": mode } },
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
    process.env.AGENTGATEWAY_BIN ? resolve(process.env.AGENTGATEWAY_BIN) : "agentgateway",
    ["-c", JSON.stringify(config)],
    {
      stdio: "ignore",
      cwd: policy?.directory,
      env: {
        ...(database && {
          BUDGET_URL: `postgresql://probe:${database.password}@127.0.0.1:${database.port}/postgres?sslmode=disable`,
        }),
        CLIENT_KEY: clientKey,
        SECOND_KEY: policy?.clients[1],
        UPSTREAM_KEY: key,
      },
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
        if (probe.status !== (policy ? 401 : 404))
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
