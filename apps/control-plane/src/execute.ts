import { agentEvent, type Step } from "@navi/protocol";
import type { FastifyBaseLogger } from "fastify";
import { candidatesFor, headers } from "./registry.ts";
import { RunTimeout, watchExecution } from "./run-timeouts.ts";
import {
  append,
  attachTrace,
  dispatch,
  finish,
  type Lease,
  loadInput,
  markThinking,
  renew,
  succeed,
  updateContext,
  updateSteps,
} from "./store.ts";

const running = new Map<string, AbortController>();

export function cancel(id: string) {
  running.get(id)?.abort();
}

async function* readEvents(body: NonNullable<Response["body"]>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const bytes of body) {
    const lines = (pending + decoder.decode(bytes, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) yield agentEvent.parse(JSON.parse(line));
  }
  if (pending || decoder.decode()) throw new Error("Truncated event");
}

export async function execute(lease: Lease, logger: FastifyBaseLogger) {
  const { id } = lease;
  let log = logger.child({ runId: id, fence: lease.fence });
  let stage = "load";
  const controller = new AbortController();
  running.set(id, controller);
  let deadlines: ReturnType<typeof watchExecution> | undefined;
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      if (!(await renew(lease))) controller.abort();
    } catch (err) {
      log.error({ err }, "lease.renew_failed");
      controller.abort();
    } finally {
      renewing = false;
    }
  }, 2000);
  try {
    const input = await loadInput(lease);
    if (!input || controller.signal.aborted) return;
    log = log.child({ sessionId: input.sessionId });
    stage = "schedule";
    const candidates = await candidatesFor(input.target);
    if (controller.signal.aborted) return;
    const node = await dispatch(lease, candidates);
    if (!node) return;
    log = log.child({ runtimeId: node.runtimeId });
    log.info("run.dispatched");
    stage = "connect";
    deadlines = watchExecution(controller);
    const response = await fetch(`${node.endpoint}/execute`, {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify({ ...input, runtimeId: node.runtimeId }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      log.warn({ statusCode: response.status }, "agent.rejected");
      throw new Error("Agent unavailable");
    }
    stage = "stream";
    let length = 0;
    const steps = new Map<string, Step>();
    let hasAnswer = false;
    for await (const event of readEvents(response.body)) {
      deadlines.onEvent();
      if (event.type === "tool.progress") continue;
      if (event.type === "context") {
        if (!(await updateContext(lease, event.context))) return;
        continue;
      }
      if (event.type === "trace") {
        if (!(await attachTrace(lease, event.trace))) return;
        log = log.child({ traceId: event.trace.id });
        log.info("run.trace");
        continue;
      }
      if (event.type === "step") {
        steps.set(event.step.id, event.step);
        if (steps.size > 32) throw new Error("Too many steps");
        await updateSteps(lease, [...steps.values()]);
        continue;
      }
      if (event.type === "error") {
        deadlines.stop();
        await finish(lease, "FAILED", event.reason);
        log.warn({ reason: event.reason }, "run.failed");
        return;
      }
      if (event.type === "thinking") {
        await markThinking(lease, event.timing.durationMs);
        continue;
      }
      if (event.type === "done") {
        if (!hasAnswer || Boolean(event.sdkId) !== Boolean(input.target))
          throw new Error("Invalid completion");
        deadlines.stop();
        stage = "commit";
        if (await succeed(lease, event.sdkId, event.usage, event.artifacts))
          log.info({ usage: event.usage }, "run.succeeded");
        return;
      }
      if (event.type === "delta") hasAnswer = true;
      length += event.text.length;
      if (length > 128000) throw new Error("Response too large");
      const rows = await append(lease, event.text, event.type);
      if (!rows.length) return;
    }
    throw new Error("Incomplete response");
  } catch (err) {
    deadlines?.stop();
    const { reason } = controller.signal;
    if (reason instanceof RunTimeout) {
      log.warn({ stage, timeout: reason.timeout, timeoutMs: reason.timeoutMs }, "run.timeout");
      await finish(
        lease,
        "INTERRUPTED",
        reason.timeout === "idle" ? "idle_timeout" : "total_timeout",
      );
      return;
    }
    log.warn({ err, stage, aborted: controller.signal.aborted }, "run.stream_failed");
    await finish(lease, "INTERRUPTED");
  } finally {
    clearInterval(timer);
    controller.abort();
    if (running.get(id) === controller) running.delete(id);
  }
}
