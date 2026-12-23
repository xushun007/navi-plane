import { Readable } from "node:stream";
import { bodyLimit, type Execution, execution } from "@navi/protocol";
import Fastify from "fastify";
import { describe, loadProvider } from "./config.ts";
import { execute } from "./runner.ts";

const app = Fastify({ bodyLimit });
app.addHook("onRequest", async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`)
    return reply.code(403).send();
});
app.get("/capabilities", async () => ({ target: describe(loadProvider()) }));

async function* events(input: Execution, controller: AbortController) {
  try {
    const stream = execute(input, controller);
    for await (const event of stream) yield `${JSON.stringify(event)}\n`;
  } catch {
    // An incomplete stream fails the Run. Never serialize SDK errors or credentials.
    if (!controller.signal.aborted) yield `${JSON.stringify({ type: "error", reason: "model" })}\n`;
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
