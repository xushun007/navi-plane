import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { type Execution, execution, executionProtocol } from "@navi/protocol/internal";
import { serviceLogger } from "@navi/protocol/logging";
import { bodyLimit, traceRef } from "@navi/protocol/public";
import Fastify from "fastify";
import { z } from "zod";
import { loadRegistry } from "./bootstrap/config.ts";
import { installDrain } from "./execution/drain.ts";
import { execute } from "./execution/runner.ts";
import { initTracing } from "./observability/tracing.ts";

loadRegistry(); // Validate trusted definitions before accepting traffic.
const runtimeId = randomUUID();
const capacity = z.coerce
  .number()
  .int()
  .min(1)
  .max(64)
  .parse(process.env.AGENT_CAPACITY ?? 4);
const port = z.coerce
  .number()
  .int()
  .min(1)
  .max(65535)
  .parse(process.env.AGENT_PORT ?? 4312);
const app = Fastify({
  bodyLimit,
  logController: new Fastify.LogController({ disableRequestLogging: true }),
  ...serviceLogger("agent-server"),
});
const tracing = initTracing(app.log);
app.addHook("onClose", async () => {
  await tracing?.shutdown();
});
const runs = installDrain(app);
app.addHook("onRequest", async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`)
    return reply.code(403).send();
});
app.get("/capabilities", async () => ({
  ...loadRegistry().capabilities,
  executionProtocol,
  runtimeId,
  capacity,
  active: runs.size,
  project: tracing?.project,
}));

app.get("/traces/:id", async (req, reply) => {
  const parsed = z.object({ id: traceRef.shape.id }).safeParse(req.params);
  if (!parsed.success || !tracing) return reply.code(404).send();
  try {
    return { url: await tracing.url(parsed.data.id) };
  } catch (err) {
    req.log.warn({ err, traceId: parsed.data.id }, "trace.lookup_failed");
    return reply.code(503).send();
  }
});
async function* events(input: Execution, controller: AbortController) {
  const trace = tracing?.start(input);
  const log = app.log.child({
    sessionId: input.sessionId,
    runId: input.runId,
    runtimeId,
    traceId: trace?.id,
  });
  log.info("agent.started");
  try {
    if (trace && tracing)
      yield JSON.stringify({ type: "trace", trace: { id: trace.id, project: tracing.project } }) +
        "\n";
    const stream = execute(input, controller, {
      model: trace?.model,
      complete: trace?.complete,
      context(stats) {
        log.info(stats, "agent.context");
        trace?.context(stats);
      },
    });
    for await (const event of stream) {
      trace?.record(event);
      if (event.type === "error") log.warn({ reason: event.reason }, "agent.failed");
      if (event.type === "step")
        log.info(
          { tool: event.step.tool, status: event.step.status, stepId: event.step.id },
          "tool.updated",
        );
      if (event.type === "done") log.info({ usage: event.usage }, "agent.completed");
      yield `${JSON.stringify(event)}\n`;
    }
  } catch (err) {
    log.warn({ err, aborted: controller.signal.aborted }, "agent.interrupted");
    if (!controller.signal.aborted) trace?.record({ type: "error", reason: "model" });
    // An incomplete stream fails the Run. Never serialize SDK errors or credentials.
    if (!controller.signal.aborted) yield `${JSON.stringify({ type: "error", reason: "model" })}\n`;
  } finally {
    trace?.end(controller.signal.aborted);
  }
}

app.post("/execute", async (req, reply) => {
  const parsed = execution.safeParse(req.body);
  if (!parsed.success || !parsed.data.runId) return reply.code(400).send();

  if (parsed.data.runtimeId !== runtimeId) return reply.code(409).send();
  if (runs.size >= capacity) return reply.code(429).send();
  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  const stream = Readable.from(events(parsed.data, controller));
  runs.track(controller, stream);
  return reply.type("application/x-ndjson").send(stream);
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port });
