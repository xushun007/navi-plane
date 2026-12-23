import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { bodyLimit, type Execution, execution } from "@navi/protocol";
import Fastify from "fastify";
import { z } from "zod";
import { describe, loadProvider } from "./config.ts";
import { execute } from "./runner.ts";
import { initTracing } from "./tracing.ts";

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
let active = 0;
const tracing = initTracing();
const app = Fastify({ bodyLimit });
app.addHook("onClose", async () => {
  await tracing?.shutdown();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close());
app.addHook("onRequest", async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`)
    return reply.code(403).send();
});
app.get("/capabilities", async () => ({
  target: describe(loadProvider()),
  runtimeId,
  capacity,
  active,
}));

async function* events(input: Execution, controller: AbortController) {
  const trace = tracing?.start(input);
  try {
    const stream = execute(input, controller, trace?.model);
    for await (const event of stream) {
      trace?.record(event);
      yield `${JSON.stringify(event)}\n`;
    }
  } catch {
    if (!controller.signal.aborted) trace?.record({ type: "error", reason: "model" });
    // An incomplete stream fails the Run. Never serialize SDK errors or credentials.
    if (!controller.signal.aborted) yield `${JSON.stringify({ type: "error", reason: "model" })}\n`;
  } finally {
    trace?.end(controller.signal.aborted);
  }
}

app.post("/execute", async (req, reply) => {
  const parsed = execution.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();

  if (parsed.data.runtimeId !== runtimeId) return reply.code(409).send();
  if (active >= capacity) return reply.code(429).send();
  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  const stream = Readable.from(events(parsed.data, controller));
  active++;
  stream.once("close", () => {
    active--;
  });
  return reply.type("application/x-ndjson").send(stream);
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port });
