import { bodyLimit, feedback, firstPrompt, prompt, traceLink } from "@navi/protocol";
import { serviceLogger } from "@navi/protocol/logging";
import Fastify from "fastify";
import { z } from "zod";
import { registerEvents } from "./events.ts";
import { cancel } from "./execute.ts";
import { agentCapabilities, headers, probe } from "./registry.ts";
import {
  cancelRun,
  createSession,
  download,
  getRun,
  history,
  listSessions,
  receipt,
  saveFeedback,
  submit,
} from "./store.ts";

import { work } from "./worker.ts";

const app = Fastify({
  bodyLimit,
  logController: new Fastify.LogController({ disableRequestLogging: true }),
  ...serviceLogger("control-plane"),
});
const params = z.object({ id: z.uuid() });
app.setErrorHandler((error, _req, reply) => {
  if (error instanceof Error && "statusCode" in error && error.statusCode === 413)
    return reply.code(413).send({ message: "文件过大" });
  if (error instanceof z.ZodError) return reply.code(400).send({ message: "请求格式错误" });
  _req.log.error({ err: error, route: _req.routeOptions.url }, "request.failed");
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
  req.log.info({ runId: result.data.id, sessionId: result.data.sessionId }, "run.accepted");
  return result.data;
});
app.post("/v1/sessions/:id/runs", async (req, reply) => {
  const { id } = params.parse(req.params);
  const { text, files } = prompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const submitted = await submit(id, text, key, files);
  if (submitted === null) return reply.code(404).send();
  if (typeof submitted === "string") return reply.code(409).send({ code: submitted });
  req.log.info({ runId: submitted.data.id, sessionId: submitted.data.sessionId }, "run.accepted");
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
  const [row] = await cancelRun(id);
  if (row) req.log.info(row, "run.cancelled");
  cancel(id);
  return { ok: true };
});
app.get("/v1/runs/:id/trace", async (req, reply) => {
  const { id } = params.parse(req.params);
  const run = await getRun(id);
  if (!run?.trace) return reply.code(404).send();
  const trace = run.trace;
  const nodes = await probe();
  for (const node of nodes) {
    if (node?.project !== trace.project) continue;
    try {
      const response = await fetch(`${node.endpoint}/traces/${trace.id}`, {
        headers,
        signal: AbortSignal.timeout(3500),
        redirect: "error",
      });
      if (response.ok) {
        const link = traceLink.parse(await response.json());
        return reply.header("Cache-Control", "no-store").redirect(link.url);
      }
      await response.body?.cancel();
    } catch (err) {
      req.log.warn({ err, runId: id, traceId: trace.id }, "trace.lookup_failed");
    }
  }
  return reply.code(503).type("text/plain").send("暂时无法连接 Langfuse，请稍后重试。");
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
void work(shutdown.signal, app.log);
