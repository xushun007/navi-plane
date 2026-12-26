import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it } from "vitest";
import { run, runtimeHealth } from "../../packages/protocol/src/index.ts";

async function reserve() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  return { port: String(address.port), release: () => socket.close() };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "exit");
  child.kill("SIGKILL");
  await closed;
}

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "drains accepted work, rejects new dispatch, and interrupts overdue streams on restart",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw new Error("Use an isolated test database");
    const [control, agent] = await Promise.all([reserve(), reserve()]);
    const base = `http://127.0.0.1:${control.port}/v1`;
    const endpoint = `http://127.0.0.1:${agent.port}`;
    const token = crypto.randomUUID();
    const headers = { Authorization: `Bearer ${token}` };
    const children: ChildProcess[] = [];
    function start(app: string, options: Record<string, string>) {
      const child = spawn(process.execPath, ["--import", "tsx", `apps/${app}/src/index.ts`], {
        stdio: "inherit",
        env: {
          NAVI_USERS: "",
          PATH: process.env.PATH,
          AGENT_TOKEN: token,
          LANGFUSE_BASE_URL: "",
          MODEL_API_KEY: "",
          ...options,
        },
      });
      children.push(child);
      return child;
    }
    function launchAgent(timeout: string) {
      return start("agent-server", {
        AGENT_PORT: agent.port,
        AGENT_CAPACITY: "1",
        AGENT_DRAIN_MS: timeout,
      });
    }
    async function health() {
      const res = await fetch(`${endpoint}/capabilities`, { headers });
      if (!res.ok) throw new Error("Agent unavailable");
      return runtimeHealth.parse(await res.json());
    }
    async function execute(runtimeId: string, reason: string, runId: string = crypto.randomUUID()) {
      const dispatchId = crypto.randomUUID();

      const response = await fetch(`${endpoint}/execute`, {
        method: "POST",
        headers: {
          ...headers,
          "x-navi-dispatch-id": dispatchId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId,
          sessionId: crypto.randomUUID(),
          runtimeId,
          target: null,
          workspaceVersion: null,
          harnessState: null,
          text: "hello",
        }),
      });
      if (reason === "duplicate") {
        expect(await response.text()).toBe("");
        return response.status;
      }
      expect(await response.json()).toEqual({
        type: "not_started",
        reason,
        runtimeId,
        runId,
        dispatchId,
      });
      return response.status;
    }
    async function submit() {
      const res = await fetch(`${base}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ text: "反转 abcdefghijklmnopqrstuv" }),
      });
      const item = run.parse(await res.json());
      return async () => {
        const history = await fetch(`${base}/sessions/${item.sessionId}/runs`);
        const rows = run.array().parse(await history.json());
        expect(rows).toHaveLength(1);
        return rows[0];
      };
    }
    const runtimes = async () => (await fetch(`${base}/runtimes`)).json();
    const streaming = (latest: Awaited<ReturnType<typeof submit>>, runtimeId: string) =>
      expect
        .poll(latest, { timeout: 8000, interval: 50 })
        .toMatchObject({ runtimeId, status: "RUNNING", answer: expect.stringMatching(/.+/) });
    try {
      control.release();
      agent.release();
      const first = launchAgent("8000");
      start("control-plane", {
        DATABASE_URL: database,
        CONTROL_PORT: control.port,
        AGENT_URL: endpoint,
      });
      await expect
        .poll(() => runtimes().catch(() => null), { timeout: 10000 })
        .toMatchObject([{ healthy: true }]);
      const original = await health();
      const accepted = await submit();
      await streaming(accepted, original.runtimeId);
      expect(await execute(original.runtimeId, "duplicate", (await accepted()).id)).toBe(409);
      expect(await execute(original.runtimeId, "capacity")).toBe(429);
      first.kill("SIGTERM");
      await expect.poll(runtimes, { interval: 40 }).toMatchObject([{ healthy: false }]);
      expect((await fetch(`${endpoint}/capabilities`, { headers })).status).toBe(503);
      expect(await execute(original.runtimeId, "draining")).toBe(503);
      const queued = await submit();
      await wait(300);
      expect(await queued()).toMatchObject({ status: "RUNNING", runtimeId: null });
      await expect
        .poll(accepted, { timeout: 8000 })
        .toMatchObject({ status: "SUCCEEDED", answer: "vutsrqponmlkjihgfedcba" });
      await expect.poll(() => first.exitCode).toBe(0);

      const second = launchAgent("150");
      await expect.poll(runtimes, { timeout: 10000 }).toMatchObject([{ healthy: true }]);
      const restarted = await health();
      expect(restarted.runtimeId).not.toBe(original.runtimeId);
      expect(await execute(original.runtimeId, "replaced")).toBe(409);
      await streaming(queued, restarted.runtimeId);
      second.kill("SIGTERM");
      await expect
        .poll(queued, { timeout: 4000 })
        .toMatchObject({ status: "INTERRUPTED", runtimeId: restarted.runtimeId });
      await expect.poll(() => second.exitCode).toBe(0);
      launchAgent("8000");
      await expect.poll(runtimes, { timeout: 10000 }).toMatchObject([{ healthy: true, active: 0 }]);
      expect(await queued()).toMatchObject({
        status: "INTERRUPTED",
        runtimeId: restarted.runtimeId,
      });
    } finally {
      await Promise.all(children.map(stop));
    }
  },
  35000,
);
