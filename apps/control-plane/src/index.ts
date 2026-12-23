import { bodyLimit, feedback, firstPrompt, prompt } from "@navi/protocol";
import Fastify from "fastify";
import { z } from "zod";
import { registerEvents } from "./events.ts";
import { cancel } from "./execute.ts";
import { agentCapabilities, probe } from "./registry.ts";
import {
  cancelRun,
  createSession,
  download,
  history,
  listSessions,
  receipt,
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
app.get("/v1/submission", async (req, reply) => {
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const { sessionId } = z.object({ sessionId: z.uuid().optional() }).parse(req.query);
  const found = await receipt(key, sessionId);
  return reply.header("Cache-Control", "no-store").send(found?.data ?? null);
});
app.post("/v1/runs", async (req, reply) => {
  const { ref, text, files } = firstPrompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  // A committed first message can be replayed even if its provider is now offline.
  const prior = await receipt(key);
  if (prior && (prior.target?.ref ?? null) !== (ref ?? null))
    return reply.code(409).send({ code: "KEY_CONFLICT" });
  const target = prior ? prior.target : ref ? (await agentCapabilities(ref))?.target : null;
  if (target === undefined || (ref && !target)) return reply.code(503).send();
  const result = await submit(target, text, key, files);
  if (!result) throw new Error("Missing session");
  if (typeof result === "string") return reply.code(409).send({ code: result });
  return result.data;
});
app.post("/v1/sessions/:id/runs", async (req, reply) => {
  const { id } = params.parse(req.params);
  const { text, files } = prompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const submitted = await submit(id, text, key, files);
  if (submitted === null) return reply.code(404).send();
  if (typeof submitted === "string") return reply.code(409).send({ code: submitted });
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
await registerEvents(app);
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
