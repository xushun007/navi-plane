import websocket from "@fastify/websocket";
import { serviceLogger } from "@navi/protocol/logging";
import {
  approvalDecision,
  bodyLimit,
  dashboard,
  dashboardHours,
  executionScope,
  externalHarness,
  feedback,
  firstPrompt,
  identity,
  projectDecision,
  runtimeAdmission,
  sessionPrompt,
  steerInput,
  traceLink,
} from "@navi/protocol/public";
import Fastify from "fastify";
import { z } from "zod";
import { identityProvider } from "../identity/index.ts";
import { cancel } from "../modules/runs/execute.ts";
import { agentCapabilities, headers, probe } from "../modules/scheduling/registry.ts";
import {
  cancelRun,
  createSession,
  dashboardMetrics,
  download,
  enqueueSteering,
  getApprovalReceipt,
  getRun,
  history,
  listExecutions,
  listSessions,
  projectVersions,
  receipt,
  recordDecision,
  reviewProject,
  runtimeState,
  saveFeedback,
  setAdmission,
  submit,
  versions,
} from "../storage.ts";
import { registerCapabilities } from "./capabilities.ts";
import { sendDownload } from "./download.ts";
import { registerEvents } from "./events.ts";
import { registerHttpEvents } from "./http-events.ts";
import { installIdentity } from "./identity.ts";
import { registerPreview } from "./preview.ts";
import { entry } from "./production.ts";
import { registerProjects } from "./project-catalog.ts";
import { registerSandbox } from "./sandbox.ts";
import { registerServices } from "./services.ts";
import { registerTasks } from "./tasks.ts";
import { registerTerminal } from "./terminal.ts";
import { registerWorkspace } from "./workspace.ts";

export const app = Fastify({
  ...(entry && { https: entry.https }),
  bodyLimit,
  logController: new Fastify.LogController({ disableRequestLogging: true }),
  ...serviceLogger("control-plane"),
});
await app.register(websocket, {
  options: { maxPayload: 128 * 1024, perMessageDeflate: false },
  errorHandler: (_error, socket) => socket.terminate(),
});
installIdentity(app, identityProvider);
entry?.register(app);
const params = z.object({ id: z.uuid() });
app.setErrorHandler((error, _req, reply) => {
  if (error instanceof Error && "statusCode" in error && error.statusCode === 413)
    return reply.code(413).send({ message: "文件过大" });
  if (error instanceof z.ZodError) return reply.code(400).send({ message: "请求格式错误" });
  _req.log.error({ err: error, route: _req.routeOptions.url }, "request.failed");
  return reply.code(500).send({ message: "服务异常" });
});

app.get("/v1/me", (req) => identity.parse(req.principal));
app.get("/v1/sessions", (req) => listSessions(req.principal));
const executionsQuery = z.strictObject({
  scope: executionScope.default("all"),
  before: z.coerce.number().nonnegative().optional(),
  id: z.uuid().optional(),
});
app.get("/v1/executions", (req, reply) => {
  const { scope, before, id } = executionsQuery.parse(req.query);
  if ((before === undefined) !== (id === undefined)) return reply.code(400).send();
  return listExecutions(
    req.principal,
    scope,
    before !== undefined && id ? { started: before, id } : undefined,
  );
});
registerTasks(app);
registerProjects(app);
registerCapabilities(app);
const runtimeSlots = async () =>
  (await probe()).map((node, index) => ({
    slot: index + 1,
    healthy: !!node,
    runtimeId: node?.runtimeId ?? null,
    active: node?.active ?? null,
    capacity: node?.capacity ?? null,
  }));
app.get("/v1/runtimes", runtimeSlots);
app.post("/v1/runtimes/:id/admission", async (req, reply) => {
  if (!identityProvider.canManageRuntimes?.(req.principal)) return reply.code(403).send();
  const { id } = params.parse(req.params);
  const input = runtimeAdmission.parse(req.body);
  // Never act on a slot number that could now refer to a different process.
  if (!(await probe()).some((node) => node?.runtimeId === id))
    return reply.code(409).send({ code: "RUNTIME_CHANGED" });
  if (!(await setAdmission(req.principal, id, input)))
    return reply.code(409).send({ code: "STALE_ADMISSION" });
  req.log.info({ runtimeId: id, paused: input.paused }, "runtime.admission_changed");
  return reply.code(204).send();
});
app.get("/v1/dashboard", async (req, reply) => {
  const { hours } = z.strictObject({ hours: dashboardHours.default("24") }).parse(req.query);
  const [data, slots] = await Promise.all([dashboardMetrics(req.principal, hours), runtimeSlots()]);
  const states = await runtimeState(
    slots.flatMap((node) => (node.runtimeId ? [node.runtimeId] : [])),
  );
  const nodes = slots.map((node) => ({
    ...node,
    admission: node.runtimeId ? states.get(node.runtimeId) : undefined,
  }));
  const canManageRuntimes = identityProvider.canManageRuntimes?.(req.principal) === true;
  return reply
    .header("Cache-Control", "private, no-store")
    .send(dashboard.parse({ ...data, actor: req.principal, hours, nodes, canManageRuntimes }));
});
app.post("/v1/sessions", async (req, reply) => {
  const { ref, projectId } = z
    .object({ projectId: z.uuid().optional(), ref: z.string().length(64).nullish() })
    .parse(req.body ?? {});
  const target = ref ? (await agentCapabilities(ref))?.target : null;
  if (target === undefined || (ref && target?.ref !== ref)) return reply.code(503).send();
  if (target?.harness === externalHarness) return reply.code(409).send({ code: "TASK_ONLY" });
  return (await createSession(req.principal, target, projectId)) ?? reply.code(404).send();
});
app.get(
  "/v1/sessions/:id/runs",
  async (req, reply) =>
    (await history(req.principal, params.parse(req.params).id)) ?? reply.code(404).send(),
);
app.get("/v1/submission", async (req, reply) => {
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const { sessionId } = z.object({ sessionId: z.uuid().optional() }).parse(req.query);
  const found = await receipt(req.principal, key, sessionId);
  return reply.header("Cache-Control", "no-store").send(found?.data ?? null);
});
app.post("/v1/runs", async (req, reply) => {
  const { ref, text, files, projectId } = firstPrompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  // A committed first message can be replayed even if its provider is now offline.
  const prior = await receipt(req.principal, key);
  if (prior && (prior.target?.ref ?? null) !== (ref ?? null))
    return reply.code(409).send({ code: "KEY_CONFLICT" });
  const target = prior ? prior.target : ref ? (await agentCapabilities(ref))?.target : null;
  if (target === undefined || (ref && !target)) return reply.code(503).send();
  const result = await submit(
    req.principal,
    target,
    text,
    key,
    files,
    undefined,
    undefined,
    projectId,
  );
  if (!result) return reply.code(404).send();
  if (typeof result === "string") return reply.code(409).send({ code: result });
  req.log.info({ runId: result.data.id, sessionId: result.data.sessionId }, "run.accepted");
  return result.data;
});
app.post("/v1/sessions/:id/runs", async (req, reply) => {
  const { id } = params.parse(req.params);
  const { text, files, continueFrom, artifact } = sessionPrompt.parse(req.body);
  const key = z.uuid().parse(req.headers["idempotency-key"]);
  const submitted = await submit(req.principal, id, text, key, files, continueFrom, artifact);
  if (submitted === null) return reply.code(404).send();
  if (typeof submitted === "string") return reply.code(409).send({ code: submitted });
  req.log.info({ runId: submitted.data.id, sessionId: submitted.data.sessionId }, "run.accepted");
  return submitted.data;
});
app.route({
  method: ["GET", "POST"],
  url: "/v1/runs/:id/project-review",
  async handler(req, reply) {
    const result = await reviewProject(
      req.principal,
      params.parse(req.params).id,
      req.method === "POST" ? projectDecision.parse(req.body) : undefined,
    );
    if (!result) return reply.code(404).send();
    if (result === "invalid") return reply.code(400).send({ code: "INVALID_REVIEW" });
    if (result === "conflict") return reply.code(409).send({ code: "STALE_VERSION" });
    return reply.header("Cache-Control", "no-store").send(result);
  },
});
const fileParams = params.extend({ fileId: z.uuid() });
const projectPath = "/v1/sessions/:id/files/:fileId/project-versions";
const versionPath = "/v1/sessions/:id/files/:fileId/versions";
// Explicit rejection for older clients. Agent publications and proposal
// decisions follow their own authorization and provenance checks.
for (const path of [projectPath, versionPath])
  app.post(path, (_req, reply) => reply.code(403).send({ code: "READ_ONLY" }));
app.get(projectPath, async (req, reply) => {
  const { id, fileId } = fileParams.parse(req.params);
  const history = await projectVersions(req.principal, id, fileId);
  if (!history) return reply.code(404).send();
  return reply.header("Cache-Control", "no-store").send(history);
});
app.get(versionPath, async (req, reply) => {
  const { id, fileId } = fileParams.parse(req.params);
  const files = await versions(req.principal, id, fileId);
  if (!files) return reply.code(404).send();
  return reply.header("Cache-Control", "no-store").send(files);
});
app.get("/v1/sessions/:id/files/:fileId", async (req, reply) => {
  const { id, fileId } = params.extend({ fileId: z.uuid() }).parse(req.params);
  const file = await download(req.principal, id, fileId);
  if (!file) return reply.code(404).send();
  return sendDownload(reply, file.name, file.data);
});
app.put("/v1/runs/:id/feedback", async (req, reply) => {
  const { value } = z.object({ value: feedback }).parse(req.body);
  const updated = await saveFeedback(req.principal, params.parse(req.params).id, value);
  return updated ?? reply.code(404).send();
});
app.get("/v1/runs/:id/approval/:stepId", async (req, reply) => {
  const { id, stepId } = z.object({ id: z.uuid(), stepId: z.uuid() }).parse(req.params);
  return (await getApprovalReceipt(req.principal, id, stepId)) ?? reply.code(404).send();
});
app.post("/v1/runs/:id/approval", async (req, reply) => {
  const { id } = params.parse(req.params);
  const decision = approvalDecision.parse(req.body);
  const accepted = await recordDecision(req.principal, id, decision.id, decision.allow);
  return reply.code(accepted ? 204 : 409).send();
});
app.post("/v1/runs/:id/steer", async (req, reply) => {
  const { id } = params.parse(req.params);
  const input = steerInput.parse(req.body);
  const result = await enqueueSteering(req.principal, id, input);
  if (!result) return reply.code(404).send();
  if (typeof result === "string") return reply.code(409).send({ code: result });
  return result;
});
app.post("/v1/runs/:id/cancel", async (req, reply) => {
  const { id } = params.parse(req.params);
  const [row] = await cancelRun(req.principal, id);
  if (row) {
    req.log.info(row, "run.cancelled");
    cancel(id);
  } else if (!(await getRun(req.principal, id))) return reply.code(404).send();
  return { ok: true };
});
app.get("/v1/runs/:id/trace", async (req, reply) => {
  const { id } = params.parse(req.params);
  const run = await getRun(req.principal, id);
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
registerHttpEvents(app);
registerTerminal(app);
registerWorkspace(app);
registerPreview(app);
registerSandbox(app);
registerServices(app);
await registerEvents(app);
