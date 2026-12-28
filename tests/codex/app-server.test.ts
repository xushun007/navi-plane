import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { execute } from "../../apps/agent-server/src/execution/runner.ts";
import { SteeringInbox } from "../../apps/agent-server/src/execution/steering.ts";
import { type AgentEvent, agentEvent } from "../../packages/protocol/src/internal.ts";
import { messagesFixture } from "../fixtures/messages.ts";
import { listen } from "../gateway/agentgateway.ts";

it("bridges Codex to Anthropic through LiteLLM with scoped tools, history, steering and cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-codex-"));
  const sessionId = randomUUID();
  const key = `sk-${randomUUID()}`;
  const steering = new SteeringInbox();
  const correction = { id: randomUUID(), text: "retain the title" };
  let mode: "save" | "resume" | "cancel" = "save";
  const controller = new AbortController();
  const watchdog = setTimeout(() => controller.abort(), 50000);
  const { server, requests } = messagesFixture(
    async (index) => {
      if (mode === "cancel") {
        controller.abort();
        return;
      }
      if (index === 0) {
        steering.offer(correction);
        await delay(250);
      }
    },
    undefined,
    "save_file",
  );
  const paths: string[] = [];
  const keys: unknown[] = [];
  server.prependListener("request", (req) => {
    paths.push(req.url ?? "");
    keys.push(req.headers["x-api-key"]);
    req.url = req.url?.replace(/^\/anthropic/, "");
  });
  const port = await listen(server);
  const reservation = createServer();
  const proxyPort = await listen(reservation);
  await reservation[Symbol.asyncDispose]();
  const origin = `http://127.0.0.1:${proxyPort}`;
  const child = spawn(
    process.env.LITELLM_BIN || "litellm",
    ["--config", "deploy/codex/litellm.yaml", "--host", "127.0.0.1", "--port", String(proxyPort)],
    {
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        HOME: root,
        LITELLM_LOCAL_MODEL_COST_MAP: "True",
        LITELLM_TELEMETRY: "False",
        NAVI_LITELLM_MODEL: "anthropic/claude-sonnet-4-5",
        NAVI_LITELLM_API_KEY: "upstream-only",
        NAVI_LITELLM_BASE_URL: `http://127.0.0.1:${port}/anthropic`,
        NAVI_LITELLM_MASTER_KEY: key,
      },
    },
  );
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let failed = false;
  child.on("error", () => {
    failed = true;
  });
  try {
    for (let i = 0; ; i++) {
      if (failed || child.exitCode !== null || i === 150)
        throw new Error("LiteLLM startup failed. Check LITELLM_BIN.");
      if (
        (
          await fetch(`${origin}/health/liveliness`, { signal: AbortSignal.timeout(500) }).catch(
            () => null,
          )
        )?.ok
      )
        break;
      await delay(200);
    }
    const data = join(root, "data");
    vi.stubEnv("NAVI_DATA_DIR", data);
    vi.stubEnv("MODEL_NAME", "");
    vi.stubEnv("NAVI_CODEX_MODEL", "navi-codex");
    vi.stubEnv("NAVI_CODEX_BASE_URL", `${origin}/v1`);
    vi.stubEnv("NAVI_CODEX_API_KEY", key);
    const target = loadRegistry().capabilities.agents.find((a) => a.agent.id === "codex");
    if (!target) throw new Error("Missing Codex target");
    const input = {
      sessionId,
      target,
      text: "file-request",
      workspaceVersion: null,
      harnessState: null,
    };
    const events: AgentEvent[] = [];
    for await (const event of execute(input, controller, undefined, steering))
      events.push(agentEvent.parse(event));
    steering.close();
    const initial = requests.length;
    expect(initial).toBe(3);
    expect(requests[2]).toContain("toolu_001");
    const done = events.find((e) => e.type === "done");
    expect(done?.artifacts).toEqual([{ name: "report.md", content: "hello world" }]);
    expect(events.filter((e) => e.type === "step").map((e) => e.step.status)).toEqual([
      "running",
      "success",
    ]);
    expect(
      events
        .filter((e) => e.type === "delta")
        .map((e) => e.text)
        .join(""),
    ).toBe("hello world");
    expect(done?.usage).toMatchObject({ input: 20, output: 10 });
    expect(events).toContainEqual({ type: "steering", status: "accepted", id: correction.id });
    expect(requests[1]).toContain(correction.text);
    expect(events).toContainEqual({ type: "steering", status: "applied", id: correction.id });
    if (!done?.publication) throw new Error("No publication");
    expect(done.publication.harnessState).toBeNull();
    expect(await readdir(join(data, sessionId, "attempts"))).toEqual([]);
    expect(
      await readdir(join(data, sessionId, "snapshots", done.publication.workspaceVersion)),
    ).toEqual(expect.arrayContaining(["workspace", ".navi-v1"]));
    mode = "resume";
    const resumed = {
      ...input,
      ...done.publication,
      text: "continue",
      history: {
        total: 1,
        gaps: 0,
        turns: [
          {
            turn: 1,
            status: "SUCCEEDED" as const,
            text: "marker-42",
            answer: "hello world",
            truncated: false,
            gap: false,
            appliedSteering: [correction.text],
          },
        ],
      },
    };
    const history: AgentEvent[] = [];
    for await (const event of execute(resumed, controller)) history.push(agentEvent.parse(event));
    expect(history[0]).toMatchObject({
      type: "context",
      context: { source: "postgres", recoveredTurns: 1 },
    });
    expect(history.at(-1)?.type).toBe("done");
    expect(requests[initial]).toContain("marker-42");
    expect(requests[initial]).toContain(correction.text);
    mode = "cancel";
    const cancelled: AgentEvent[] = [];
    try {
      for await (const event of execute(resumed, controller)) cancelled.push(event);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
    expect(controller.signal.aborted).toBe(true);
    expect(cancelled.some((e) => e.type === "done")).toBe(false);
    expect(await readdir(join(data, sessionId, "attempts"))).toEqual([]);
    expect(paths).toEqual(Array(initial + 2).fill("/anthropic/v1/messages"));
    expect(keys).toEqual(Array(initial + 2).fill("upstream-only"));
    for (const raw of requests) {
      expect(JSON.parse(raw).tools.map((t: { name: string }) => t.name)).toEqual(["save_file"]);
      expect(raw.includes(key)).toBe(false);
    }
  } finally {
    clearTimeout(watchdog);
    steering.close();
    controller.abort();
    vi.unstubAllEnvs();
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await closed;
    clearTimeout(timer);
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
