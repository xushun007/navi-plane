import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { LangfuseClient } from "@langfuse/client";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import {
  type LangfuseGeneration,
  type LangfuseTool,
  setLangfuseTracerProvider,
  startObservation,
} from "@langfuse/tracing";
import { type AgentEvent, agentFailureReason, type Execution } from "@navi/protocol/internal";
import type { Usage } from "@navi/protocol/public";
import { TracerProvider } from "@opentelemetry/sdk-trace";

import { codexHarness } from "../bootstrap/config.ts";
import type { ContextStats } from "../harness/context.ts";

function config() {
  const keys = ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"];
  const env = keys.some((k) => process.env[k] !== undefined)
    ? process.env
    : parseEnv(readFileSync(new URL("../../../../.env", import.meta.url), "utf8"));
  const [address, publicKey, secretKey] = keys.map((k) => env[k]?.trim());
  if (!address && !publicKey && !secretKey) return;
  if (!address || !publicKey || !secretKey) throw new Error("Incomplete configuration");
  const url = new URL(address);
  const local =
    url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid endpoint");
  return {
    baseUrl: url.href.replace(/\/+$/, ""),
    publicKey,
    secretKey,
    capture: env.LANGFUSE_CAPTURE_CONTENT === "true",
  };
}

type TraceLogger = { warn(message: string): void };

export function initTracing(log: TraceLogger = console) {
  try {
    const options = config();
    if (!options) return;
    const { capture, ...credentials } = options;
    const client = new LangfuseClient({ ...credentials, timeout: 2 });
    const project = createHash("sha256")
      .update(JSON.stringify([credentials.baseUrl, credentials.publicKey]))
      .digest("hex");
    const processor = new LangfuseSpanProcessor({ ...credentials, flushInterval: 2, timeout: 5 });
    const provider = new TracerProvider({ spanProcessors: [processor] });
    setLangfuseTracerProvider(provider);
    return {
      project,
      url: (id: string) => client.getTraceUrl(id),
      start: (input: Execution) => observe(() => startRun(input, capture, log), log),
      shutdown: () => provider.shutdown().catch(() => log.warn("trace.flush_failed")),
    };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      log.warn("trace.configuration_invalid");
  }
}

function observe<T>(fn: () => T, log: TraceLogger) {
  try {
    return fn();
  } catch {
    log.warn("trace.observation_failed");
  }
}

function startRun(input: Execution, capture: boolean, log: TraceLogger) {
  const safe = (fn: () => void) => observe(fn, log);
  const metadata = {
    runtimeId: input.runtimeId,
    runId: input.runId ?? randomUUID(),
    attachments: input.files?.length ?? 0,
    mode: input.target ? "sdk" : "demo",
  };
  const root = startObservation(
    "navi.run",
    { metadata, ...(capture && { input: input.text }) },
    { asType: "agent" },
  );
  const attributes = { "session.id": input.sessionId, "langfuse.trace.name": "navi.run" };
  root.otelSpan.setAttributes(attributes);
  const tools = new Map<string, LangfuseTool>();
  let generation: LangfuseGeneration | undefined;
  let output = "";
  let thinking = "";
  let first = true;
  let status = "interrupted";
  let calls = 0;
  let offset = 0;
  function recordUsage(u: Usage) {
    generation?.update({
      usageDetails: {
        input: u.input,
        output: u.output,
        cache_read_input_tokens: u.read,
        cache_creation_input_tokens: u.write,
        total: u.input + u.output + u.read + u.write,
      },
      ...(u.cost?.currency === "USD" && { costDetails: { total: u.cost.amount } }),
      metadata: { ...metadata, call: calls, cost: u.cost },
    });
  }
  function closeGeneration(level: "DEFAULT" | "WARNING" | "ERROR", statusMessage: string) {
    generation
      ?.update({
        level,
        statusMessage,
        ...(capture && { output: output.slice(offset) }),
        ...(thinking && { metadata: { thinking } }),
      })
      .end();
    generation = undefined;
  }
  return {
    id: root.traceId,
    context: (stats: ContextStats) =>
      safe(() => {
        Object.assign(metadata, stats);
        root.update({ metadata });
      }),
    model: (model: string) =>
      safe(() => {
        if (generation) closeGeneration("WARNING", "incomplete");
        first = true;
        offset = output.length;
        thinking = "";
        calls++;
        generation = root.startObservation(
          input.target?.harness === codexHarness ? "codex-app-server" : "claude-agent-sdk",
          {
            model,
            metadata: { ...metadata, call: calls },
            ...(capture && calls === 1 && { input: input.text }),
          },
          { asType: "generation" },
        );
        generation.otelSpan.setAttributes(attributes);
      }),
    complete: (usage: Usage) =>
      safe(() => {
        recordUsage(usage);
        closeGeneration("DEFAULT", "success");
      }),
    record: (event: AgentEvent) =>
      safe(() => {
        switch (event.type) {
          case "thinking.delta":
            if (capture) thinking += event.text;
            break;
          case "delta":
            if (first) generation?.update({ completionStartTime: new Date() });
            first = false;
            if (capture) output += event.text;
            break;
          case "step": {
            const { id, tool, status } = event.step;
            if (status === "running") {
              // Approval updates can repeat the same running step.
              if (tools.has(id)) break;
              const span = root.startObservation(
                tool,
                { metadata: { runId: metadata.runId, stepId: id } },
                { asType: "tool" },
              );
              span.otelSpan.setAttributes(attributes);
              tools.set(id, span);
            } else {
              tools
                .get(id)
                ?.update({
                  level: status === "failed" ? "ERROR" : "DEFAULT",
                  statusMessage: status,
                })
                .end();
              tools.delete(id);
            }
            break;
          }
          case "error":
            status = agentFailureReason(event);
            break;
          case "done": {
            status = "success";
            if (generation && calls === 1 && event.usage) recordUsage(event.usage);
            break;
          }
        }
      }),
    end: (aborted: boolean) =>
      safe(() => {
        if (aborted && status === "interrupted") status = "cancelled";
        const level =
          status === "success" ? "DEFAULT" : status === "cancelled" ? "WARNING" : "ERROR";
        for (const span of tools.values()) span.update({ level, statusMessage: status }).end();
        const result = { statusMessage: status, ...(capture && { output }) };
        closeGeneration(level, status);
        root.update({ ...result, level }).end();
      }),
  };
}

export type ModelObserver = Partial<
  Pick<ReturnType<typeof startRun>, "model" | "complete" | "context">
>;
