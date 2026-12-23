import { setTimeout as wait } from "node:timers/promises";
import { bodyLimit, feedback, prompt } from "@navi/protocol";
import Fastify from "fastify";
import { z } from "zod";
import { cancel } from "./execute.ts";
import { agentCapabilities, probe } from "./registry.ts";
import {
  cancelRun,
  createSession,
  download,
  getRun,
  history,
  listSessions,
  saveFeedback,
  submit,
} from "./store.ts";

import { work } from "./worker.ts";

const app = Fastify({ bodyLimit });
const params = z.object({ id: z.uuid() });
app.setErrorHandler((error, _req, reply) => {
  if (error instanceof Error && "statusCode" in error && error.statusCode === 413)
    return reply.code(413).send({ message: "文件过大" });
  if (error instanceof z.ZodError) return reply.code(400).send({ message: "请求格式错误" });
  console.error("Control Plane request failed");
  return reply.code(500).send({ message: "服务异常" });
});

app.get("/v1/sessions", listSessions);
app.get(
  "/v1/capabilities",
  async (_req, reply) => (await agentCapabilities()) ?? reply.code(503).send(),
);
app.get("/v1/runtimes", async () =>
  (await probe()).map((node, index) => ({
    slot: index + 1,
    healthy: !!node,
    runtimeId: node?.runtimeId ?? null,
    active: node?.active ?? null,
    capacity: node?.capacity ?? null,
  })),
);
app.post("/v1/sessions", async (req, reply) => {
  const { ref } = z.object({ ref: z.string().length(64).nullish() }).parse(req.body ?? {});
  if (!ref) return createSession(null);
  const target = (await agentCapabilities(ref))?.target;
  if (!target || target.ref !== ref) return reply.code(503).send();
  return createSession(target);
});
app.get("/v1/sessions/:id/runs", (req) => history(params.parse(req.params).id));
app.post("/v1/sessions/:id/runs", async (req, reply) => {
  const { id } = params.parse(req.params);
  const { text, files } = prompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const submitted = await submit(id, text, key, files);
  if (submitted === null) return reply.code(404).send();
  if (!submitted || submitted.data.text !== text) return reply.code(409).send();
  return submitted.data;
});
app.get("/v1/sessions/:id/files/:fileId", async (req, reply) => {
  const { id, fileId } = params.extend({ fileId: z.uuid() }).parse(req.params);
  const file = await download(id, fileId);
  if (!file) return reply.code(404).send();
  const encoded = encodeURIComponent(file.name).replaceAll("'", "%27");
  return reply
    .headers({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    })
    .send(file.data);
});
app.put("/v1/runs/:id/feedback", async (req, reply) => {
  const { value } = z.object({ value: feedback }).parse(req.body);
  const updated = await saveFeedback(params.parse(req.params).id, value);
  return updated ?? reply.code(404).send();
});
app.post("/v1/runs/:id/cancel", async (req) => {
  const { id } = params.parse(req.params);
  await cancelRun(id);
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
const shutdown = new AbortController();
app.addHook("onClose", async () => shutdown.abort());
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.CONTROL_PORT ?? 4311),
});
void work(shutdown.signal);
