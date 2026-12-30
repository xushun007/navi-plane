import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { exampleServer } from "../../apps/agent-server/src/examples/mcp.ts";
import { decide } from "../../apps/agent-server/src/execution/approvals.ts";
import { execute } from "../../apps/agent-server/src/execution/runner.ts";
import { SteeringInbox } from "../../apps/agent-server/src/execution/steering.ts";
import * as codexServer from "../../apps/agent-server/src/harness/codex/server.ts";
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
  const mcp = exampleServer();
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
    // Simulate missing the start notification while keeping the real RPC response.
    const open = codexServer.appServer;
    const spy = vi.spyOn(codexServer, "appServer").mockImplementationOnce(async (...args) => {
      const server = await open(...args);
      return {
        ...server,
        async *messages() {
          for await (const packet of server.messages())
            if (packet.method !== "turn/started") yield packet;
          throw Error("Unexpected stream end");
        },
      };
    });
    const events: AgentEvent[] = [];
    for await (const event of execute(input, controller, undefined, steering))
      events.push(agentEvent.parse(event));
    spy.mockRestore();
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
    const reports = events.filter((e) => e.type === "context").map((e) => e.context);
    expect(reports.some((r) => r.modelPhase === "active")).toBe(true);
    expect(reports.at(-1)?.modelProgress).toEqual({ input: 20, output: 10, read: 0, write: 0 });
    expect(reports.at(-1)).toMatchObject({
      workspacePrepareMs: expect.any(Number),
      harnessInitMs: expect.any(Number),
      contextRestoreMs: expect.any(Number),
      modelFirstEventMs: expect.any(Number),
    });
    expect(reports.at(-1)?.llmTtftMs).toBeUndefined();
    expect(reports.at(-1)?.reasoningOutputTokens).toBe(2);
    expect(events.findLast((e) => e.type === "context")?.context.lastInputTokens).toBe(10);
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
        total: 21,
        gaps: 0,
        turns: Array.from({ length: 16 }, (_, index) => {
          const turn = index === 0 ? 1 : index + 6;
          return {
            turn,
            status: "SUCCEEDED" as const,
            text: `question-${turn}-${"问".repeat(870)}`,
            answer: `reply-${turn}-${"答".repeat(1460)}`,
            truncated: false,
            gap: false,
            appliedSteering: turn === 21 ? [correction.text] : undefined,
          };
        }),
      },
    };
    const history: AgentEvent[] = [];
    for await (const event of execute(resumed, controller)) history.push(agentEvent.parse(event));
    expect(history[0]).toMatchObject({
      type: "context",
      context: {
        source: "postgres",
        priorTurns: 21,
        recoveredTurns: 16,
        omittedTurns: 5,
        truncatedAnswers: 15,
      },
    });
    expect(history[1]).toMatchObject({ type: "context", context: { modelPhase: "active" } });
    expect(history.at(-1)?.type).toBe("done");
    expect(history.findLast((e) => e.type === "context")?.context).toMatchObject({
      recoveredTurns: 16,
      omittedTurns: 5,
      truncatedAnswers: 15,
      lastInputTokens: 10,
    });
    const report = history[0];
    if (report.type !== "context") throw Error("Missing recovery report");
    const messages = JSON.parse(requests[initial]).messages as { role: string; content: unknown }[];
    const prompt = JSON.stringify(messages);
    expect(
      messages.some(
        (m) => m.role === "assistant" && JSON.stringify(m.content).includes("reply-21-"),
      ),
    ).toBe(true);
    expect(messages.at(-1)?.role).toBe("user");
    expect(JSON.stringify(messages.at(-1)?.content)).toContain("continue");
    expect(JSON.stringify(messages.at(-1)?.content)).not.toContain("question-21-");
    expect(prompt.split("question-21-")).toHaveLength(2);
    for (const turn of resumed.history.turns) expect(prompt).toContain(turn.text);
    const omitted = resumed.history.turns.filter((t) => !prompt.includes(t.answer));
    expect(prompt).toContain("reply-21-");
    expect(report.context.truncatedAnswers).toBe(omitted.length);

    expect(requests[initial]).toContain(correction.text);
    const baseline = requests.length;
    expect(baseline).toBe(initial + 1);
    const url = `http://127.0.0.1:${await listen(mcp)}/mcp`;
    vi.stubEnv(
      "NAVI_MCP_SERVERS",
      JSON.stringify([{ name: "sample", url, tools: ["lookup"], requireApproval: ["lookup"] }]),
    );
    vi.stubEnv(
      "NAVI_AGENTS",
      JSON.stringify([
        {
          id: "workspace",
          harness: "codex",
          name: "Workspace",
          model: "navi-codex",
          instructions: "Follow user requests.",
          tools: ["bash", "save_file"],
          skills: ["review-guide"],
          mcp: ["sample"],
        },
      ]),
    );
    const workspace = loadRegistry().capabilities.agents.find((a) => a.agent.id === "workspace");
    if (!workspace) throw new Error("Missing workspace");
    for (const approve of [true, false]) {
      const runId = randomUUID();
      const trace: AgentEvent[] = [];
      const offset = requests.length;
      for await (const event of execute(
        { ...input, sessionId: randomUUID(), runId, target: workspace, text: "runtime-regression" },
        controller,
      )) {
        trace.push(agentEvent.parse(event));
        if (event.type === "step" && event.step.approval?.status === "pending") {
          expect(decide(runId, event.step.id, approve)).toBe(true);
        }
      }
      expect(trace).toContainEqual(
        expect.objectContaining({
          type: "step",
          step: expect.objectContaining({ tool: "skill", name: "review-guide", status: "success" }),
        }),
      );
      expect(trace).toContainEqual(
        expect.objectContaining({
          type: "step",
          workCheckpoint: expect.any(String),
          step: expect.objectContaining({ tool: "bash", exitCode: 0, changesTotal: 1 }),
        }),
      );
      expect(trace).toContainEqual(
        expect.objectContaining({
          type: "step",
          step: expect.objectContaining({
            tool: "mcp",
            name: "sample.lookup",
            status: approve ? "success" : "failed",
          }),
        }),
      );
      expect(requests.slice(offset).join("").includes("Navi Plane coordinates")).toBe(approve);
      expect(trace.find((e) => e.type === "done")?.artifacts).toEqual([
        { name: "report.md", content: "hello\n" },
      ]);
    }
    const disabledSkills = workspace.agent.skills?.map((s) => s.version);
    const disabled: AgentEvent[] = [];
    for await (const event of execute(
      { ...input, sessionId: randomUUID(), target: workspace, disabledSkills, text: "No tools" },
      controller,
    ))
      disabled.push(event);
    expect(disabled.at(-1)?.type).toBe("done");
    expect(requests.at(-1)).not.toContain("review-guide");
    expect(
      JSON.parse(requests.at(-1) ?? "{}").tools.map((t: { name: string }) => t.name),
    ).not.toContain("Skill");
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
    expect(paths).toEqual(Array(requests.length).fill("/anthropic/v1/messages"));
    expect(keys).toEqual(Array(requests.length).fill("upstream-only"));
    for (const raw of [...requests.slice(0, baseline), ...requests.slice(-1)]) {
      expect(JSON.parse(raw).tools.map((t: { name: string }) => t.name)).toEqual(["save_file"]);
      expect(raw.includes(key)).toBe(false);
    }
  } finally {
    clearTimeout(watchdog);
    steering.close();
    controller.abort();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    child.kill();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await closed;
    clearTimeout(timer);
    mcp.closeAllConnections();
    if (mcp.listening) await mcp[Symbol.asyncDispose]();
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
