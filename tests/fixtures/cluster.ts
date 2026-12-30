import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { expect } from "vitest";
import { agentEvent, execution, type Run, run } from "../../packages/protocol/src/index.ts";

export const capacity = 4;
const database = process.env.NAVI_TEST_DATABASE_URL;

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback port");
  return address.port;
}

export async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

// Exercise the real HTTP and database paths. Count dispatches independently of Run status.
export async function cluster(truncateCompletion = false) {
  const completed = new Set<string>();
  if (!database) throw new Error("Use a dedicated PostgreSQL test database");
  const children: ChildProcess[] = [];
  const token = crypto.randomUUID();
  const dispatches = new Map<string, number>();
  let agentPort: number;
  const proxy = createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    const bytes = Buffer.concat(body);
    const runId =
      req.url === "/execute" ? execution.parse(JSON.parse(bytes.toString())).runId : undefined;
    if (runId) dispatches.set(runId, (dispatches.get(runId) ?? 0) + 1);
    const upstream = request(
      {
        host: "127.0.0.1",
        port: agentPort,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.on("error", () => res.destroy());
        if (truncateCompletion && runId) {
          // Deliver every delta but truncate the terminal NDJSON frame, even
          // when transport chunks split UTF-8 characters or combine frames.
          let pending = "";
          reply.setEncoding("utf8");
          reply.on("data", (chunk: string) => {
            const lines = (pending + chunk).split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
              if (agentEvent.parse(JSON.parse(line)).type === "done") {
                completed.add(runId);
                res.end(line.slice(0, -1));
                return;
              }
              res.write(`${line}\n`);
            }
          });
          reply.on("end", () => {
            if (!res.writableEnded) res.end(pending);
          });
        } else reply.pipe(res);
      },
    );
    res.on("close", () => upstream.destroy());
    upstream.on("error", () => res.destroy());
    upstream.end(bytes);
  });
  const proxyPort = await listen(proxy);

  async function start(
    service: "agent-server" | "control-plane",
    accounts?: { file: string; authorization: string },
  ) {
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    if (service === "agent-server") agentPort = port;
    const child = spawn(process.execPath, ["--import", "tsx", `apps/${service}/src/index.ts`], {
      env: {
        NAVI_USERS: "",
        NAVI_USERS_FILE: accounts?.file ?? "",
        NAVI_ARTIFACT_DIR: process.env.NAVI_ARTIFACT_DIR,
        NAVI_DATA_DIR: process.env.NAVI_DATA_DIR,
        RUN_OWNER_DAILY_TOKENS: "0",
        RUN_TENANT_DAILY_TOKENS: "0",
        RUN_TOKEN_RESERVATION: "0",
        RUN_TOTAL_TIMEOUT_MS: "0",
        RUN_IDLE_TIMEOUT_MS: "300000",
        LOG_LEVEL: "silent",
        PATH: process.env.PATH,
        AGENT_TOKEN: token,
        ...(service === "agent-server"
          ? {
              AGENT_PORT: String(port),
              AGENT_CAPACITY: String(capacity),
              MODEL_API_KEY: "",
              LANGFUSE_BASE_URL: "",
            }
          : {
              RUN_GLOBAL_CONCURRENCY: "0",
              RUN_OWNER_CONCURRENCY: "0",
              CONTROL_PORT: String(port),
              DATABASE_URL: database,
              AGENT_URL: `http://127.0.0.1:${proxyPort}`,
            }),
      },
      stdio: "inherit",
    });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    const endpoint = service === "agent-server" ? "/capabilities" : "/v1/runtimes";
    await expect
      .poll(
        async () => {
          const res = await fetch(base + endpoint, {
            headers: { authorization: accounts?.authorization ?? `Bearer ${token}` },
            signal: AbortSignal.timeout(1500),
          }).catch(() => null);
          if (!res?.ok) return false;
          const state = await res.json();
          return service === "agent-server" ? !!state.runtimeId : state[0]?.healthy;
        },
        { timeout: 10000 },
      )
      .toBe(true);
    return { child, base };
  }
  return {
    start,
    dispatches,
    completed,
    async close() {
      await Promise.all(children.map(kill));
      proxy.closeAllConnections();
      proxy.close();
    },
  };
}

export async function submit(
  base: string,
  text: string,
  key = crypto.randomUUID(),
  authorization?: string,
) {
  const response = await fetch(`${base}/v1/runs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      ...(authorization && { authorization }),
    },
    body: JSON.stringify({ text }),
  });
  expect(response.status).toBe(200);
  return run.parse(await response.json());
}

export async function state(base: string, prior: Run) {
  const response = await fetch(`${base}/v1/sessions/${prior.sessionId}/runs`);
  const runs = run.array().parse(await response.json());
  expect(runs).toHaveLength(1);
  expect(runs[0].id).toBe(prior.id);
  return runs[0];
}
