import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { initTracing } from "../../apps/agent-server/src/observability/tracing.ts";

it.each([false, true])("exports Langfuse observations with capture=%s", async (capture) => {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const body = req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw;
    requests.push(`${req.url} ${body.toString()}`);
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    vi.stubEnv("LANGFUSE_BASE_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-fixture");
    vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-fixture");
    vi.stubEnv("LANGFUSE_CAPTURE_CONTENT", String(capture));
    const tracing = initTracing();
    if (!tracing) throw new Error("Missing provider");
    const sessionId = randomUUID(),
      runId = randomUUID(),
      id = randomUUID();
    const run = tracing.start({
      sessionId,
      runId,
      target: { model: "fixture-model", ref: "a".repeat(64) },
      workspaceVersion: null,
      harnessState: null,
      text: "private-prompt",
    });
    run?.context({
      source: "sdk+postgres",
      priorTurns: 5,
      missingTurns: 2,
      recoveredTurns: 2,
      omittedTurns: 0,
      truncatedAnswers: 0,
      transcriptMissing: false,
    });
    run?.model("fixture-model");
    for (const status of ["running", "running", "success"] as const)
      run?.record({ type: "step", step: { id, tool: "save", status, name: "private-name.txt" } });
    run?.record({ type: "thinking.delta", text: "private-" });
    run?.record({ type: "thinking.delta", text: "thinking" });
    run?.record({ type: "delta", text: "private-answer" });
    run?.record({
      type: "done",
      publication: {
        workspaceVersion: randomUUID(),
        harnessState: { format: "other-v1", ref: "sensitive-reference" },
      },
      usage: { input: 12, output: 4, read: 3, write: 1, cost: null },
    });
    run?.end(false);
    const failed = tracing.start({
      sessionId,
      runId: randomUUID(),
      target: { model: "fixture-model", ref: "a".repeat(64) },
      workspaceVersion: null,
      harnessState: null,
      text: "private-failure",
    });
    failed?.model("fixture-model");
    failed?.record({ type: "error", reason: "model", modelFailure: "model_rate_limit" });
    failed?.end(false);
    await tracing.shutdown();
    const payload = requests.join("");
    for (const key of [
      "/api/public/otel/v1/traces",
      sessionId,
      runId,
      id,
      "fixture-model",
      "generation",
      "sdk+postgres",
      "recoveredTurns",
      "navi.run",
      "model_rate_limit",
      "usage_details",
      "20",
    ])
      expect(payload.includes(key), key).toBe(true);
    expect(payload).not.toMatch(/private-name|sk-lf-fixture|sensitive-reference/);
    if (capture) {
      expect(payload).toContain("private-prompt");
      expect(payload).toContain("private-answer");
      expect(payload).toContain("metadata.thinking");
      expect(payload.split("private-thinking")).toHaveLength(2);
    } else expect(payload).not.toContain("private-");
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});
