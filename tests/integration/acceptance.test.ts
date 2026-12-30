import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { expect, it } from "vitest";
import { agentEvent, execution, type Run, run } from "../../packages/protocol/src/index.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback port");
  return address.port;
}

async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

// Exercise the real HTTP and database paths. Count dispatches independently of Run status.
async function cluster(truncateCompletion = false) {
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

  async function start(service: "agent-server" | "control-plane") {
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    if (service === "agent-server") agentPort = port;
    const child = spawn(process.execPath, ["--import", "tsx", `apps/${service}/src/index.ts`], {
      env: {
        NAVI_USERS: "",
        PATH: process.env.PATH,
        AGENT_TOKEN: token,
        ...(service === "agent-server"
          ? {
              AGENT_PORT: String(port),
              AGENT_CAPACITY: "4",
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
            headers: { authorization: `Bearer ${token}` },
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

async function submit(base: string, text: string, key = crypto.randomUUID()) {
  const response = await fetch(`${base}/v1/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify({ text }),
  });
  expect(response.status).toBe(200);
  return run.parse(await response.json());
}

async function state(base: string, prior: Run) {
  const response = await fetch(`${base}/v1/sessions/${prior.sessionId}/runs`);
  const runs = run.array().parse(await response.json());
  expect(runs).toHaveLength(1);
  expect(runs[0].id).toBe(prior.id);
  return runs[0];
}

const longText = `反转 ${"0123456789".repeat(50)}`;
const acceptance = it.skipIf(!database);
acceptance(
  "T07 interrupts an in-flight Run when the Agent Server is killed and never redispatches it",
  async () => {
    const pool = await cluster();
    try {
      const agent = await pool.start("agent-server");
      const { base } = await pool.start("control-plane");
      const key = crypto.randomUUID();
      const active = await submit(base, longText, key);
      await expect
        .poll(() => state(base, active))
        .toMatchObject({ status: "RUNNING", answer: expect.stringMatching(/.+/) });
      await kill(agent.child);
      await expect
        .poll(() => state(base, active), { timeout: 10000 })
        .toMatchObject({ status: "INTERRUPTED", answer: expect.stringMatching(/.+/) });
      await pool.start("agent-server");
      const replay = await submit(base, longText, key);
      expect(replay).toMatchObject({ id: active.id, status: "INTERRUPTED" });
      expect(pool.dispatches.get(active.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  40000,
);

acceptance(
  "T09 restarts two competing controllers without replaying uncertain dispatches",
  async () => {
    const pool = await cluster();
    try {
      await pool.start("agent-server");
      const old = await pool.start("control-plane");
      const active = await Promise.all(Array.from({ length: 4 }, () => submit(old.base, longText)));
      await expect.poll(() => active.map((r) => pool.dispatches.get(r.id))).toEqual([1, 1, 1, 1]);
      const queued = await submit(old.base, "计算 24 × 7");
      await kill(old.child);
      expect(pool.dispatches.has(queued.id)).toBe(false);
      const [first, second] = await Promise.all([
        pool.start("control-plane"),
        pool.start("control-plane"),
      ]);
      const outcomes = () => Promise.all(active.map((r) => state(first.base, r)));
      expect((await outcomes()).map((r) => r.status)).toEqual(Array(4).fill("RUNNING"));
      await expect
        .poll(async () => (await outcomes()).map((r) => r.status), {
          timeout: 22000,
          interval: 300,
        })
        .toEqual(Array(4).fill("INTERRUPTED"));
      await expect
        .poll(() => state(second.base, queued), { timeout: 8000 })
        .toMatchObject({ status: "SUCCEEDED", answer: "24 × 7 = 168" });
      for (const run of [...active, queued]) expect(pool.dispatches.get(run.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  50000,
);

acceptance(
  "keeps the answer and tool evidence without inferring delivery from a truncated completion",
  async () => {
    const pool = await cluster(true);
    try {
      await pool.start("agent-server");
      const old = await pool.start("control-plane");
      const key = crypto.randomUUID();
      const text = "计算 24 × 7";
      const initial = await submit(old.base, text, key);
      await expect
        .poll(() => state(old.base, initial), { timeout: 10000 })
        .toMatchObject({
          status: "INTERRUPTED",
          answer: "24 × 7 = 168",
          steps: [{ tool: "calculate", status: "success" }],
        });
      expect(pool.completed.has(initial.id)).toBe(true);
      await kill(old.child);
      const replacement = await pool.start("control-plane");
      const receipt = await submit(replacement.base, text, key);
      expect(receipt).toMatchObject({
        id: initial.id,
        status: "INTERRUPTED",
        answer: "24 × 7 = 168",
      });
      expect(await state(replacement.base, initial)).toEqual(receipt);
      expect(pool.dispatches.get(initial.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  30000,
);
