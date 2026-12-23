import { Readable } from "node:stream";
import { bodyLimit, type Execution, execution } from "@navi/protocol";
import Fastify from "fastify";
import { describe, loadProvider } from "./config.ts";
import { execute } from "./runner.ts";
import { initTracing } from "./tracing.ts";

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
app.get("/capabilities", async () => ({ target: describe(loadProvider()) }));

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

  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  return reply.type("application/x-ndjson").send(Readable.from(events(parsed.data, controller)));
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port: 4312 });
