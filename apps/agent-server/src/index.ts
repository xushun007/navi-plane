import { Readable } from "node:stream";
import { type Execution, execution } from "@navi/protocol";
import Fastify from "fastify";
import { claude } from "./claude.ts";
import { describe, loadProvider } from "./config.ts";
import { fake } from "./fake.ts";

const app = Fastify();
app.addHook("onRequest", async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`)
    return reply.code(403).send();
});
app.get("/capabilities", async () => ({ target: describe(loadProvider()) }));

async function* events(input: Execution, controller: AbortController) {
  try {
    const provider = input.target ? loadProvider() : null;
    if (input.target && describe(provider)?.ref !== input.target.ref)
      throw new Error("Model configuration changed");
    const stream = provider
      ? claude(input, controller, provider)
      : fake(input.text, controller.signal);
    for await (const event of stream) yield `${JSON.stringify(event)}\n`;
  } catch {
    // An incomplete stream fails the Run. Never serialize SDK errors or credentials.
    if (!controller.signal.aborted) console.error("Execution failed", input.sessionId);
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
