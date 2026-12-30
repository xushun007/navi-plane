import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { Readable } from "node:stream";
import websocket from "@fastify/websocket";
import {
  agentFailureReason,
  dispatchHeader,
  dispatchRejection,
  type Execution,
  execution,
  executionProtocol,
  mountPermit,
  previewLookup,
  rejectionStatus,
  type SandboxRequest,
  sandboxRequest,
  serviceRequest,
  volumeImport,
  volumeLookup,
  workspaceProbe,
} from "@navi/protocol/internal";
import { serviceLogger } from "@navi/protocol/logging";
import { approvalDecision, bodyLimit, mcpCheck, steerInput, traceRef } from "@navi/protocol/public";
import Fastify from "fastify";
import { z } from "zod";
import { codexHarness, loadRegistry } from "./bootstrap/config.ts";
import { registerSkillSource } from "./capabilities/github.ts";
import { probeMcp } from "./capabilities/mcp.ts";
import { decide } from "./execution/approvals.ts";
import { installDrain } from "./execution/drain.ts";
import { grantMount, guardedEvents } from "./execution/mount.ts";
import { execute } from "./execution/runner.ts";
import { SteeringInbox } from "./execution/steering.ts";
import { checkCodex } from "./harness/codex/server.ts";
import { initTracing } from "./observability/tracing.ts";
import { e2bAccess, manageE2B } from "./sandbox/e2b.ts";
import { lookupPreview, previewSocket } from "./sandbox/preview.ts";
import { manageService } from "./sandbox/services.ts";
import { terminalSession } from "./sandbox/terminal.ts";
import { browseVolume } from "./sandbox/volume-files.ts";
import { importVolumeFile } from "./sandbox/volume-import.ts";
import { workspaceHandler } from "./workspace/api.ts";
import { probeWorkspace } from "./workspace/workspace.ts";

if (process.env.NODE_ENV === "production") {
  if (!/^[!-~]{16,}$/.test(process.env.AGENT_TOKEN ?? ""))
    throw Error("Set a strong AGENT_TOKEN for production");
  if (process.env.HOST && process.env.HOST !== "127.0.0.1")
    throw Error("Production Agent must bind to loopback");
  if (!isAbsolute(process.env.NAVI_DATA_DIR ?? "")) throw Error("Set an absolute NAVI_DATA_DIR");
  const { target, agents } = loadRegistry().capabilities;
  if (!target && !agents.length) throw Error("Configure a production model or agent");
}
// Validate the experimental isolation contract before advertising the adapter.
if (loadRegistry().capabilities.agents.some((a) => a.harness === codexHarness)) await checkCodex();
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
await app.register(websocket, {
  options: { maxPayload: 131072, perMessageDeflate: false },
  errorHandler: (_error, socket) => socket.terminate(),
});
app.get("/terminal", { websocket: true }, (socket) => terminalSession(socket));
app.post("/workspace", workspaceHandler);
app.post("/workspace/probe", { bodyLimit: 1024 }, async (req, reply) => {
  const parsed = workspaceProbe.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  if (parsed.data.runtimeId !== runtimeId) return reply.code(409).send();
  return { runtimeId, state: await probeWorkspace(parsed.data) };
});
function boundAccess(request: Pick<SandboxRequest, "target" | "sandboxScope">) {
  const config = loadRegistry().resolveBound(request);
  return config && e2bAccess(config);
}

app.get("/preview/socket", { websocket: true }, (socket, req) => {
  try {
    const header = req.headers["x-navi-preview"];
    if (typeof header !== "string") return socket.close(1008);
    const request = previewLookup.parse(
      JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    );
    const access = boundAccess(request);
    if (!access || !request.port) return socket.close(1008);
    previewSocket(socket, request, access.lookup);
  } catch {
    socket.close(1008);
  }
});
app.post("/preview", async (req, reply) => {
  reply.header("Cache-Control", "no-store");
  const parsed = previewLookup.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const access = boundAccess(parsed.data);
  if (!access) return reply.code(404).send();
  return lookupPreview(parsed.data, access.lookup);
});
app.post("/volume/import", async (req, reply) => {
  const parsed = volumeImport.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const access = boundAccess(parsed.data);
  if (!access) return reply.code(404).send();
  return reply
    .type("application/json")
    .send(JSON.stringify(await importVolumeFile(access, parsed.data).catch(() => "unknown")));
});
app.post("/volume", async (req, reply) => {
  reply.header("Cache-Control", "no-store");
  const parsed = volumeLookup.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const access = boundAccess(parsed.data);
  if (!access?.volume) return reply.code(404).send();
  return browseVolume(access, parsed.data).catch(() => ({ state: "unavailable" }));
});
app.post("/services", async (req, reply) => {
  reply.header("Cache-Control", "no-store");
  const parsed = serviceRequest.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const access = boundAccess(parsed.data);
  if (!access) return reply.code(404).send();
  return manageService(access, parsed.data);
});
app.post("/sandbox", async (req, reply) => {
  const parsed = sandboxRequest.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const config = loadRegistry().resolveSandbox(parsed.data);
  if (!config) return reply.code(404).send();
  try {
    return await manageE2B(config, parsed.data);
  } catch {
    return reply.code(503).send();
  }
});
// Probe only a registered binding. Discovery validates the full allowlist without tools/call.
const checking = new Map<string, ReturnType<typeof probeMcp>>();
app.post("/mcp/check", async (req, reply) => {
  const check = mcpCheck.safeParse(req.body);
  if (!check.success) return reply.code(400).send();
  const { ref, version } = check.data;
  const registry = loadRegistry();
  const target = [registry.capabilities.target, ...registry.capabilities.agents].find(
    (t) => t?.ref === ref,
  );
  const binding =
    target && registry.resolve(target)?.mcp?.find((b) => b.profile.version === version);
  if (!binding) return reply.code(404).send();
  let pending = checking.get(version);
  if (!pending) {
    pending = probeMcp(binding).finally(() => checking.delete(version));
    checking.set(version, pending);
  }
  return pending;
});
registerSkillSource(app);
app.get("/capabilities", async () => {
  const registry = loadRegistry();
  return {
    ...registry.capabilities,
    sandboxScope: registry.sandboxScope,
    storageScope: registry.storageScope,
    pinnedSource: true,
    skillPackages: true,
    skillPolicy: true,
    skillImport: true,
    executionProtocol,
    runtimeId,
    capacity,
    active: runs.size,
    project: tracing?.project,
  };
});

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
app.post("/mount-permit", async (req, reply) => {
  const permit = mountPermit.parse(req.body);
  if (permit.runtimeId !== runtimeId || !grantMount(permit.runId, permit.id))
    return reply.code(409).send();
  return reply.code(204).send();
});
const inboxes = new Map<string, SteeringInbox>();
const decision = approvalDecision.extend({ runtimeId: z.uuid(), runId: z.uuid() });
app.post("/approval", async (req, reply) => {
  const v = decision.parse(req.body);
  if (v.runtimeId !== runtimeId || !decide(v.runId, v.id, v.allow)) return reply.code(409).send();
  return reply.code(204).send();
});
const delivery = z.strictObject({ runtimeId: z.uuid(), runId: z.uuid(), item: steerInput });
app.post("/steer", async (req, reply) => {
  const parsed = delivery.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  const { runId, item } = parsed.data;
  if (parsed.data.runtimeId !== runtimeId || !inboxes.get(runId)?.offer(item))
    return reply.code(409).send();
  return reply.code(204).send();
});

async function* events(input: Execution, controller: AbortController, inbox?: SteeringInbox) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let firstTextMs: number | undefined;
  const timing = () => ({ elapsedMs: elapsed(), firstTextMs });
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
    const stream = execute(
      input,
      controller,
      {
        model: trace?.model,
        complete: trace?.complete,
        context(stats) {
          log.info(stats, "agent.context");
          trace?.context(stats);
        },
      },
      inbox,
    );
    for await (const event of guardedEvents(input, stream, controller.signal)) {
      trace?.record(event);
      if (event.type === "delta") firstTextMs ??= elapsed();
      if (event.type === "error")
        log.warn({ ...timing(), reason: agentFailureReason(event) }, "agent.failed");
      if (event.type === "step")
        log.info(
          { tool: event.step.tool, status: event.step.status, stepId: event.step.id },
          "tool.updated",
        );
      if (event.type === "done") log.info({ ...timing(), usage: event.usage }, "agent.completed");
      yield `${JSON.stringify(event)}\n`;
    }
  } catch (err) {
    log.warn({ ...timing(), err, aborted: controller.signal.aborted }, "agent.interrupted");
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

  const { runId, runtimeId: requested } = parsed.data;
  // A duplicate could already be executing. Never certify it as not started.
  if (runs.has(runId)) return reply.code(409).send();
  function reject(reason: keyof typeof rejectionStatus) {
    const id = z.uuid().safeParse(req.headers[dispatchHeader]);
    const status = rejectionStatus[reason];
    if (!id.success || !requested) return reply.code(status).send();
    return reply.code(status).send(
      dispatchRejection.parse({
        type: "not_started",
        reason,
        runId,
        runtimeId: requested,
        dispatchId: id.data,
      }),
    );
  }
  if (requested !== runtimeId) return reject("replaced");
  if (
    parsed.data.target?.cloud?.storage === "agenticfs" &&
    (!parsed.data.storageScope || parsed.data.storageScope !== loadRegistry().storageScope)
  )
    return reject("replaced");
  if (parsed.data.sandboxId) {
    const { target, sandboxScope } = parsed.data;
    if (!target || !loadRegistry().resolveBound({ target, sandboxScope }))
      return reject("replaced");
  }
  if (runs.draining) return reject("draining");
  if (runs.size >= capacity) return reject("capacity");
  const controller = new AbortController();
  reply.raw.once("close", () => controller.abort());
  const inbox = parsed.data.target ? new SteeringInbox() : undefined;
  const stream = Readable.from(events(parsed.data, controller, inbox));
  if (inbox) {
    inboxes.set(runId, inbox);
    const close = () => {
      if (inboxes.get(runId) === inbox) inboxes.delete(runId);
      inbox.close();
    };
    controller.signal.addEventListener("abort", close, { once: true });
    stream.once("close", close);
  }
  runs.track(runId, controller, stream);
  return reply.type("application/x-ndjson").send(stream);
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port });
