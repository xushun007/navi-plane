import { agentEvent } from "@navi/protocol/internal";
import { bodyLimit, type Step } from "@navi/protocol/public";
import type { FastifyBaseLogger } from "fastify";
import { recordSandbox } from "../../infrastructure/postgres/sandbox.ts";
import {
  append,
  attachTrace,
  dispatch,
  finish,
  type Lease,
  loadInput,
  markSteering,
  markThinking,
  renew,
  succeed,
  updateContext,
  updatePlan,
  updateSteps,
} from "../../infrastructure/postgres/store.ts";
import { candidatesFor, headers } from "../scheduling/registry.ts";
import { deltaBatch } from "./delta-batch.ts";
import { RunTimeout, watchExecution } from "./run-timeouts.ts";
import { notifySteering, relaySteering } from "./steering.ts";

const running = new Map<string, AbortController>();

export function cancel(id: string) {
  running.get(id)?.abort();
}

class OversizedEvent extends Error {}

// Bound each NDJSON frame before parsing. Transport framing is independent
// of the accumulated answer, reasoning and model token budget.
async function* readEvents(body: NonNullable<Response["body"]>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let bytesInFrame = 0;
  for await (const bytes of body) {
    let offset = 0;
    while (offset < bytes.length) {
      const newline = bytes.indexOf(10, offset);
      const end = newline === -1 ? bytes.length : newline;
      bytesInFrame += end - offset;
      if (bytesInFrame > bodyLimit) throw new OversizedEvent();
      pending += decoder.decode(bytes.subarray(offset, end), { stream: newline === -1 });
      if (newline === -1) break;
      yield agentEvent.parse(JSON.parse(pending));
      pending = "";
      bytesInFrame = 0;
      offset = end + 1;
    }
  }
  if (bytesInFrame) throw new Error("Truncated event");
}

export async function execute(lease: Lease, logger: FastifyBaseLogger) {
  const { id } = lease;
  let log = logger.child({ runId: id, fence: lease.fence });
  let stage = "load";
  const controller = new AbortController();
  running.set(id, controller);
  const deltas = deltaBatch(controller, async (text, type) => {
    const rows = await append(lease, text, type);
    return rows.length > 0;
  });
  let deadlines: ReturnType<typeof watchExecution> | undefined;
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    try {
      if (!(await renew(lease))) controller.abort();
      else notifySteering(id);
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
    const candidates = (await candidatesFor(input.target)).filter(
      (node) => !input.disabledSkills?.length || node.skillPolicy,
    );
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
    if (input.target && !controller.signal.aborted)
      relaySteering(lease, node, controller.signal, log);
    const steps = new Map<string, Step>();
    let currentItem: string | undefined;
    let hasAnswer = false;
    for await (const event of readEvents(response.body)) {
      deadlines.onEvent();
      if (event.type === "delta" || event.type === "thinking.delta") {
        await deltas.feed(event.type, event.text);
        if (event.type === "delta") hasAnswer = true;
        continue;
      }
      await deltas.boundary();
      controller.signal.throwIfAborted();
      if (event.type === "sandbox") {
        if (!input.target?.cloud || !(await recordSandbox(lease, event.sandbox)))
          throw new Error("Invalid sandbox binding");
        continue;
      }
      if (event.type === "tool.progress") continue;
      if (event.type === "steering") {
        await markSteering(lease, event.id, event.status);
        continue;
      }
      if (event.type === "plan") {
        if (!(await updatePlan(lease, event.plan))) return;
        const active = event.plan.filter((item) => item.status === "in_progress");
        currentItem = active.length === 1 ? active[0].title : undefined;
        continue;
      }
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
        // Use one clock across the whole step, including argument preparation.
        const now = Date.now();
        const { id, status } = event.step;
        const previous = steps.get(id);
        const started = previous?.started ?? (status === "running" ? now : undefined);
        steps.set(id, {
          ...event.step,
          // Preserve the plan observed at start even if a later update renamed or removed it.
          planItem: previous ? previous.planItem : status === "running" ? currentItem : undefined,
          started,
          finished: status === "running" ? undefined : now,
        });
        await updateSteps(
          lease,
          [...steps.values()],
          event.step.tool === "bash" && event.step.status === "success"
            ? event.workCheckpoint
            : undefined,
        );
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
        if (!hasAnswer || Boolean(event.publication) !== Boolean(input.target))
          throw new Error("Invalid completion");
        deadlines.stop();
        stage = "commit";
        if (await succeed(lease, event.publication, event.usage, event.artifacts))
          log.info({ usage: event.usage }, "run.succeeded");
        return;
      }
    }
    throw new Error("Incomplete response");
  } catch (err) {
    deadlines?.stop();
    await deltas.boundary();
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
    if (err instanceof OversizedEvent) {
      log.warn({ stage, limitBytes: bodyLimit }, "run.event_too_large");
      await finish(lease, "INTERRUPTED", "event_too_large");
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
