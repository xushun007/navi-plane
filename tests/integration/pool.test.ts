import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { expect, it } from "vitest";
import { capabilities, run, session } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

async function port(server: Server = createServer()) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  return addr.port;
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "exit");
  child.kill("SIGKILL");
  await closed;
}
it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "balances sessions and resumes SDK history on a survivor",
  async () => {
    const { server, requests } = messagesFixture();
    const dir = await mkdtemp(join(tmpdir(), "navi-pool-"));
    const children: ChildProcess[] = [];
    const reservations = [createServer(), createServer(), createServer()];
    const [a, b, c] = await Promise.all(reservations.map(port));
    const base = `http://127.0.0.1:${c}/v1`;
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      AGENT_TOKEN: crypto.randomUUID(),
      NAVI_DATA_DIR: dir,
      MODEL_NAME: "deepseek-flash",
      MODEL_API_KEY: "fixture-only",
      MODEL_BASE_URL: `http://127.0.0.1:${await port(server)}`,
      LANGFUSE_BASE_URL: "",
    };
    function start(app: string, config: Record<string, string>) {
      const child = spawn(process.execPath, ["--import", "tsx", `apps/${app}/src/index.ts`], {
        env: { ...env, ...config },
        stdio: "inherit",
      });
      children.push(child);
      return child;
    }
    async function api(path: string, data?: unknown, key = crypto.randomUUID()): Promise<unknown> {
      const res = await fetch(
        base + path,
        data === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "idempotency-key": key,
              },
              body: JSON.stringify(data),
            },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }
    async function turn(id: string, text: string) {
      const path = `/sessions/${id}/runs`;
      const submitted = run.parse(await api(path, { text }));
      for (let i = 0; i < 150; i++) {
        const item = run
          .array()
          .parse(await api(path))
          .find((r) => r.id === submitted.id);
        if (item && item.status !== "RUNNING") {
          expect(item.status).toBe("SUCCEEDED");
          return item;
        }
        await wait(100);
      }
      throw new Error("Run timeout");
    }
    try {
      for (const s of reservations) s.close();
      const agents = [a, b].map((p) =>
        start("agent-server", { AGENT_PORT: String(p), AGENT_CAPACITY: "1" }),
      );
      start("control-plane", {
        CONTROL_PORT: String(c),
        DATABASE_URL: process.env.NAVI_TEST_DATABASE_URL ?? "",
        AGENT_URLS: [a, b].map((p) => `http://127.0.0.1:${p}`).join(","),
      });
      await expect
        .poll(() => api("/runtimes").catch(() => null), { timeout: 10000 })
        .toMatchObject([{ healthy: true }, { healthy: true }]);
      const nodes = await api("/runtimes");
      const target = capabilities.parse(await api("/capabilities")).target;
      if (!target) throw new Error("Missing fixture model");
      const create = async () => session.parse(await api("/sessions", { ref: target.ref })).id;
      const [one, two] = await Promise.all([create(), create()]);
      const [left, right] = await Promise.all([turn(one, "alpha-731"), turn(two, "bravo-429")]);
      expect(left.runtimeId).toBeTruthy();
      expect(right.runtimeId).not.toBe(left.runtimeId);
      const lost = Array.isArray(nodes)
        ? nodes.findIndex((n) => n.runtimeId === left.runtimeId)
        : -1;
      expect(lost).toBeGreaterThanOrEqual(0);
      await stop(agents[lost]);
      expect(await api("/runtimes")).toContainEqual(
        expect.objectContaining({ healthy: false, slot: lost + 1 }),
      );
      const next = await turn(one, "continue-932");
      expect(next.runtimeId).toBe(right.runtimeId);
      const body = requests.find((raw) => raw.includes("continue-932"));
      expect(body).toContain("alpha-731");
      expect(body).not.toContain("bravo-429");

      await stop(agents[1 - lost]);
      const path = `/sessions/${one}/runs`;
      const queued = run.parse(await api(path, { text: "after-outage" }));
      await wait(500);
      const latest = async () =>
        run
          .array()
          .parse(await api(path))
          .at(-1);
      expect(await latest()).toMatchObject({ id: queued.id, status: "RUNNING", runtimeId: null });
      start("agent-server", { AGENT_PORT: String(a), AGENT_CAPACITY: "1" });
      await expect
        .poll(latest, { timeout: 12000 })
        .toMatchObject({ id: queued.id, status: "SUCCEEDED" });
      const restored = await latest();
      expect(restored?.runtimeId).toBeTruthy();
      expect([left.runtimeId, right.runtimeId]).not.toContain(restored?.runtimeId);
      expect(requests.filter((raw) => raw.includes("after-outage"))).toHaveLength(1);

      const key = crypto.randomUUID();
      const post = async () =>
        run.parse(await api("/runs", { ref: target.ref, text: "same-first-712" }, key));
      const [first, ...replays] = await Promise.all(Array.from({ length: 6 }, post));
      for (const result of replays)
        expect(result).toMatchObject({ id: first.id, sessionId: first.sessionId });
      await expect
        .poll(post, { timeout: 10000 })
        .toMatchObject({ id: first.id, status: "SUCCEEDED" });
      expect(await api(`/sessions/${first.sessionId}/runs`)).toHaveLength(1);
      expect(requests.filter((raw) => raw.includes("same-first-712"))).toHaveLength(1);
    } finally {
      await Promise.all(children.map(stop));
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  45000,
);
