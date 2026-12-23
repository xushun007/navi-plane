import { setTimeout as wait } from "node:timers/promises";
import { feedback, prompt } from "@navi/protocol";
import Fastify from "fastify";
import { z } from "zod";
import { agentCapabilities, cancel, execute } from "./execute.ts";
import {
  createSession,
  finish,
  getRun,
  history,
  listSessions,
  saveFeedback,
  submit,
} from "./store.ts";

const app = Fastify();
const params = z.object({ id: z.uuid() });
app.setErrorHandler((error, _req, reply) => {
  if (error instanceof z.ZodError) return reply.code(400).send({ message: "请求格式错误" });
  console.error("Control Plane request failed");
  return reply.code(500).send({ message: "服务异常" });
});

app.get("/v1/sessions", listSessions);
app.get("/v1/capabilities", agentCapabilities);
app.post("/v1/sessions", async (req, reply) => {
  const { ref } = z.object({ ref: z.string().length(64).nullish() }).parse(req.body ?? {});
  if (!ref) return createSession(null);
  const { target } = await agentCapabilities();
  if (target?.ref !== ref) return reply.code(503).send();
  return createSession(target);
});
app.get("/v1/sessions/:id/runs", (req) => history(params.parse(req.params).id));
app.post("/v1/sessions/:id/runs", async (req, reply) => {
  const { id } = params.parse(req.params);
  const { text } = prompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const submitted = await submit(id, text, key);
  if (submitted === null) return reply.code(404).send();
  if (!submitted || submitted.data.text !== text) return reply.code(409).send();
  if (submitted.input)
    void execute(submitted.data.id, submitted.input).catch(() =>
      console.error("Run persistence failed", submitted.data.id),
    );
  return submitted.data;
});
app.put("/v1/runs/:id/feedback", async (req, reply) => {
  const { value } = z.object({ value: feedback }).parse(req.body);
  const updated = await saveFeedback(params.parse(req.params).id, value);
  return updated ?? reply.code(404).send();
});
app.post("/v1/runs/:id/cancel", async (req) => {
  const { id } = params.parse(req.params);
  await finish(id, "CANCELLED");
  cancel(id);
  return { ok: true };
});
app.get("/v1/runs/:id/events", async (req, reply) => {
  const { id } = params.parse(req.params);
  let last = -1;
  reply.hijack();
  const out = reply.raw;
  out.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  try {
    while (!out.destroyed) {
      const data = await getRun(id);
      if (!data) break;
      if (data.sequence > last) {
        last = data.sequence;
        out.write(`id: ${last}\ndata: ${JSON.stringify(data)}\n\n`);
      }
      if (data.status !== "RUNNING") break;
      await wait(80);
    }
  } finally {
    out.end();
  }
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port: 4311 });
