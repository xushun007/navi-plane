import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { LangfuseSpanProcessor } from "@langfuse/otel";
import {
  type LangfuseGeneration,
  type LangfuseTool,
  setLangfuseTracerProvider,
  startObservation,
} from "@langfuse/tracing";
import type { AgentEvent, Execution } from "@navi/protocol";
import { TracerProvider } from "@opentelemetry/sdk-trace";

function config() {
  const keys = ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"];
  const env = keys.some((k) => process.env[k] !== undefined)
    ? process.env
    : parseEnv(readFileSync(new URL("../../../.env", import.meta.url), "utf8"));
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

export function initTracing() {
  try {
    const options = config();
    if (!options) return;
    const { capture, ...credentials } = options;
    const processor = new LangfuseSpanProcessor({ ...credentials, flushInterval: 2, timeout: 5 });
    const provider = new TracerProvider({ spanProcessors: [processor] });
    setLangfuseTracerProvider(provider);
    return {
      start: (input: Execution) => safe(() => startRun(input, capture)),
      shutdown: () => provider.shutdown().catch(() => console.warn("Langfuse flush failed")),
    };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      console.warn("Langfuse disabled. Check Agent Server tracing configuration.");
  }
}

function safe<T>(fn: () => T) {
  try {
    return fn();
  } catch {
    console.warn("Langfuse observation failed");
  }
}

function startRun(input: Execution, capture: boolean) {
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
  return {
    model: (model: string) =>
      safe(() => {
        generation = root.startObservation(
          "claude-agent-sdk",
          { model, metadata, ...(capture && { input: input.text }) },
          { asType: "generation" },
        );
        generation.otelSpan.setAttributes(attributes);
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
            status = event.reason;
            break;
          case "done": {
            status = "success";
            const u = event.usage;
            if (u)
              generation?.update({
                usageDetails: {
                  input: u.input,
                  output: u.output,
                  cache_read_input_tokens: u.read,
                  cache_creation_input_tokens: u.write,
                  total: u.input + u.output + u.read + u.write,
                },
                ...(u.cost?.currency === "USD" && { costDetails: { total: u.cost.amount } }),
                metadata: { ...metadata, cost: u.cost },
              });
            if (event.sdkId) root.update({ metadata: { ...metadata, sdkSessionId: event.sdkId } });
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
        generation?.update({ ...result, level, ...(thinking && { metadata: { thinking } }) }).end();
        root.update({ ...result, level }).end();
      }),
  };
}
