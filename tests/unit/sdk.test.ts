import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import type { Publication } from "../../packages/protocol/src/internal.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it("streams through the installed SDK and resumes its transcript against a local Messages fixture", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-sdk-"));
  vi.stubEnv("NAVI_DATA_DIR", dir);
  const { server, requests } = messagesFixture();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local server");
    const provider = {
      model: "deepseek-flash",
      key: "fixture-only",
      baseURL: `http://127.0.0.1:${address.port}`,
    };
    const sessionId = crypto.randomUUID();
    async function turn(text: string, prior: Publication | null) {
      const stream = claude(
        {
          sessionId,
          text,
          ...(prior ?? { workspaceVersion: null, harnessState: null }),
          target: { model: provider.model, ref: "a".repeat(64) },
        },
        new AbortController(),
        provider,
      );
      const chunks: string[] = [];
      const timings = [];
      let publication: Publication | null = null;
      for await (const event of stream) {
        expect(event.type).not.toBe("plan");
        if (event.type === "delta") chunks.push(event.text);
        else if (event.type === "thinking" || event.type === "thinking.delta") timings.push(event);
        else if (event.type === "done") {
          publication = event.publication;
          expect(event.usage).toMatchObject({ input: 10, output: 2 });
        }
      }
      expect(timings).toEqual([
        { type: "thinking", timing: { durationMs: null } },
        { type: "thinking.delta", text: "provider-summary" },
        { type: "thinking", timing: { durationMs: expect.any(Number) } },
      ]);
      expect(chunks).toEqual(["hello", " world"]);
      if (!publication) throw new Error("Missing session id");
      return publication;
    }
    const first = await turn("remember apple", null);
    const next = await turn("which fruit?", first);
    expect(next.workspaceVersion).not.toBe(next.harnessState?.ref);
    expect(next.workspaceVersion).not.toBe(first.workspaceVersion);
    expect(first.workspaceVersion).not.toBe(first.harnessState?.ref);
    expect(next.harnessState?.ref).not.toBe(first.harnessState?.ref);
    const second = requests.find((body) => body.includes("which fruit?"));
    expect(second).toContain("remember apple");
    expect(second).toContain("hello world");
    expect(second).toContain("deepseek-flash");
    const observer = { model: vi.fn(), complete: vi.fn() };
    const events = [];
    for await (const event of claude(
      {
        sessionId: crypto.randomUUID(),
        text: "file-request",
        workspaceVersion: null,
        harnessState: null,
        target: { model: provider.model, ref: "a".repeat(64) },
      },
      new AbortController(),
      provider,
      [{ name: "plan.txt", text: "attachment-42" }],
      observer,
    ))
      events.push(event);
    expect(events.filter((e) => e.type === "tool.progress")).toEqual([{ type: "tool.progress" }]);
    expect(events.findIndex((event) => event.type === "step")).toBeLessThan(
      events.findIndex((event) => event.type === "tool.progress"),
    );
    const reports = events.filter((e) => e.type === "context").map((e) => e.context);
    expect(reports.at(-1)).toMatchObject({
      workspacePrepareMs: expect.any(Number),
      harnessInitMs: expect.any(Number),
      contextRestoreMs: expect.any(Number),
      modelFirstEventMs: expect.any(Number),
    });
    expect(reports.map((r) => r.modelProgress).filter(Boolean)).toEqual([
      { calls: 1, input: 10, output: 8, read: 0, write: 0, limitHits: 0 },
      { calls: 2, input: 20, output: 10, read: 0, write: 0, limitHits: 0 },
    ]);
    expect(observer.model).toHaveBeenCalledTimes(2);
    expect(observer.complete).toHaveBeenCalledTimes(2);
    expect(observer.complete).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ input: 10, output: 8 }),
    );
    expect(observer.complete).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ input: 10, output: 2 }),
    );
    expect(
      requests.some((raw) => raw.includes("attachment-42") && raw.includes("mcp__navi__save_file")),
    ).toBe(true);
    const steps = events.filter((e) => e.type === "step").map((e) => e.step);
    expect(new Set(steps.map((step) => step.id)).size).toBe(1);
    expect(steps).toMatchObject([
      { status: "running", phase: "preparing" },
      { status: "running", phase: "executing", name: "report.md" },
      { status: "success", name: "report.md", characters: 11 },
    ]);
    expect(steps[0]).not.toHaveProperty("name", "report.md");
    expect(JSON.stringify(steps)).not.toContain("hello world");
    expect(events.at(-1)).toMatchObject({
      type: "done",
      artifacts: [{ name: "report.md", content: "hello world" }],
    });
  } finally {
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it("routes SDK requests for an HTTPS model through the host proxy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-sdk-proxy-"));
  vi.stubEnv("NAVI_DATA_DIR", dir);
  const server = createServer();
  const controller = new AbortController();
  const destinations: string[] = [];
  server.on("connect", (request, socket) => {
    destinations.push(request.url ?? "");
    socket.destroy();
    controller.abort();
  });
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No proxy");
    vi.stubEnv("https_proxy", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("no_proxy", "localhost");
    const provider = { model: "fixture", key: "fixture-only", baseURL: "https://model.invalid" };
    const stream = claude(
      {
        sessionId: crypto.randomUUID(),
        text: "test",
        workspaceVersion: null,
        harnessState: null,
        target: { model: provider.model, ref: "a".repeat(64) },
      },
      controller,
      provider,
    );
    try {
      for await (const event of stream) {
        expect(event.type).not.toBe("done");
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
    expect(destinations).toContain("model.invalid:443");
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
