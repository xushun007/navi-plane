import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/claude.ts";

it("streams through the installed SDK and resumes its transcript against a local Messages fixture", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-sdk-"));
  vi.stubEnv("NAVI_DATA_DIR", dir);
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!req.url?.startsWith("/v1/messages?") && req.url !== "/v1/messages") {
      res.writeHead(404).end();
      return;
    }
    requests.push(raw);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function event(type: string, data: object) {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    }
    event("message_start", {
      message: {
        id: `msg_test_${requests.length}`,
        type: "message",
        role: "assistant",
        content: [],
        model: "deepseek-flash",
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    });
    if (raw.includes("file-request") && !raw.includes("toolu_001")) {
      event("content_block_start", {
        index: 0,
        content_block: {
          type: "tool_use",
          name: "mcp__navi__save_file",
          id: "toolu_001",
          input: {},
        },
      });
      event("content_block_delta", {
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify({ name: "report.md", content: "hello world" }),
        },
      });
      event("content_block_stop", { index: 0 });
      event("message_delta", {
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 8 },
      });
      event("message_stop", {});
      res.end();
      return;
    }
    event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
    event("content_block_delta", {
      index: 0,
      delta: { type: "thinking_delta", thinking: "provider-summary" },
    });
    event("content_block_delta", {
      index: 0,
      delta: { type: "signature_delta", signature: "not-for-ui" },
    });
    event("content_block_stop", { index: 0 });
    event("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    for (const text of ["hello", " world"])
      event("content_block_delta", { index: 1, delta: { type: "text_delta", text } });
    event("content_block_stop", { index: 1 });
    event("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    event("message_stop", {});
    res.end();
  });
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
    async function turn(text: string, resume: string | null) {
      const stream = claude(
        { sessionId, text, resume, target: { model: provider.model, ref: "a".repeat(64) } },
        new AbortController(),
        provider,
      );
      const chunks: string[] = [];
      const timings = [];
      let sdkId: string | null = null;
      for await (const event of stream) {
        if (event.type === "delta") chunks.push(event.text);
        else if (event.type === "thinking" || event.type === "thinking.delta") timings.push(event);
        else if (event.type === "done") {
          sdkId = event.sdkId;
          expect(event.usage).toMatchObject({ input: 10, output: 2 });
        }
      }
      expect(timings).toEqual([
        { type: "thinking", timing: { durationMs: null } },
        { type: "thinking.delta", text: "provider-summary" },
        { type: "thinking", timing: { durationMs: expect.any(Number) } },
      ]);
      expect(chunks).toEqual(["hello", " world"]);
      if (!sdkId) throw new Error("Missing session id");
      return sdkId;
    }
    const first = await turn("remember apple", null);
    const next = await turn("which fruit?", first);
    expect(next).not.toBe(first);
    const second = requests.find((body) => body.includes("which fruit?"));
    expect(second).toContain("remember apple");
    expect(second).toContain("hello world");
    expect(second).toContain("deepseek-flash");
    const events = [];
    for await (const event of claude(
      {
        sessionId: crypto.randomUUID(),
        text: "file-request",
        resume: null,
        target: { model: provider.model, ref: "a".repeat(64) },
      },
      new AbortController(),
      provider,
      [{ name: "plan.txt", text: "attachment-42" }],
    ))
      events.push(event);
    expect(
      requests.some((raw) => raw.includes("attachment-42") && raw.includes("mcp__navi__save_file")),
    ).toBe(true);
    expect(events.filter((e) => e.type === "step").map((e) => e.step.status)).toEqual([
      "running",
      "success",
    ]);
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
