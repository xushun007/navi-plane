import { agentFailureReason } from "@navi/protocol/internal";
import {
  bodyLimit,
  type ContextReport,
  externalHarness,
  type Identity,
  type Step,
} from "@navi/protocol/public";
import type { FastifyBaseLogger } from "fastify";
import { leaseDurationMs } from "../../domain/scheduling.ts";
import { identityProvider } from "../../identity/index.ts";
import {
  append,
  attachTrace,
  authorizeMount,
  dispatch,
  finish,
  type Lease,
  loadInput,
  markSteering,
  markThinking,
  recordSandbox,
  rejectDispatch,
  renew,
  succeed,
  updateContext,
  updatePlan,
  updateSteps,
} from "../../storage.ts";
import { candidatesFor } from "../scheduling/registry.ts";
import { checkWorkspaces, OversizedEvent, sendPermit, startExecution } from "./agent-client.ts";
import { relayApproval } from "./approvals.ts";
import { deltaBatch } from "./delta-batch.ts";
import { RunTimeout, watchExecution } from "./run-timeouts.ts";
import { notifySteering, relaySteering } from "./steering.ts";

const running = new Map<string, AbortController>();

export function cancel(id: string) {
  running.get(id)?.abort();
}

export async function execute(
  lease: Lease,
  logger: FastifyBaseLogger,
  enabled: (actor: Identity) => boolean = (actor) => identityProvider.isEnabled(actor),
) {
  const { id } = lease;
  let log = logger.child({ runId: id, fence: lease.fence });
  let stage = "load";
  const claimedAt = performance.now();
  let dispatchedAt: number | undefined;
  let firstOutputMs: number | undefined;
  let historyReadMs: number | undefined;
  let context: ContextReport | undefined;
  const controller = new AbortController();
  running.set(id, controller);
  const deltas = deltaBatch(controller, async (text, type) => {
    const rows = await append(lease, text, type);
    return rows.length > 0;
  });
  let deadlines: ReturnType<typeof watchExecution> | undefined;
  // Database fencing protects writes, but an unanswered renewal cannot stop
  // an active agent. Never extend this deadline on progress or a late reply.
  let validUntil = (lease.claimStartedAt ?? claimedAt) + leaseDurationMs;
  function expire() {
    if (controller.signal.aborted) return;
    log.warn({ stage }, "lease.confirmation_timeout");
    controller.abort();
  }
  const arm = () => setTimeout(expire, Math.max(0, Math.ceil(validUntil - performance.now())));
  let guard = arm();
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing || controller.signal.aborted) return;
    const sentAt = performance.now();
    if (sentAt >= validUntil) return expire();
    renewing = true;
    try {
      const renewed = await renew(lease);
      if (controller.signal.aborted) return;
      if (!renewed) return controller.abort();
      if (performance.now() >= validUntil) return expire();
      // Use request start, not response arrival: a delayed ACK is older.
      validUntil = sentAt + leaseDurationMs;
      clearTimeout(guard);
      guard = arm();
      notifySteering(id);
    } catch (err) {
      log.error({ err }, "lease.renew_failed");
      controller.abort();
    } finally {
      renewing = false;
    }
  }, 2000);
  try {
    if (performance.now() >= validUntil) return expire();
    const input = await loadInput(lease, (ms) => {
      historyReadMs = ms;
    });
    if (!input || controller.signal.aborted) return;
    log = log.child({ sessionId: input.sessionId });
    stage = "schedule";
    const loadedAt = performance.now();
    const candidates = (await candidatesFor(input.target)).filter(
      (node) =>
        (!input.pinnedSource || node.pinnedSource) &&
        (!input.sandboxId || (!!input.sandboxScope && input.sandboxScope === node.sandboxScope)) &&
        (!input.storageScope ||
          input.storageScope === node.storageScope ||
          input.storageScope === node.sandboxScope) &&
        (!input.disabledSkills?.length || node.skillPolicy) &&
        (!input.personalSkill || node.skillImport) &&
        (!input.personalSkill?.assets || node.skillPackages),
    );
    if (controller.signal.aborted) return;
    const discoveredAt = performance.now();
    let dispatchMs = 0;
    let reservations = 0;
    let early = false;
    let node: Awaited<ReturnType<typeof dispatch>>;
    for await (const batch of checkWorkspaces(candidates, input, controller.signal)) {
      if (controller.signal.aborted) return;
      const start = performance.now();
      node = await dispatch(lease, batch.nodes, batch.partial, enabled);
      dispatchMs += performance.now() - start;
      reservations++;
      early = batch.partial && !!node;
      if (node) break;
    }
    log.info(
      {
        queueAgeMs: lease.queueAgeMs,
        loadMs: Math.round(loadedAt - claimedAt),
        discoveryMs: Math.round(discoveredAt - loadedAt),
        preflightMs: Math.round(performance.now() - discoveredAt - dispatchMs),
        dispatchMs: Math.round(dispatchMs),
        candidates: candidates.length,
        reservations,
        early,
        reserved: !!node,
      },
      "run.schedule",
    );
    if (!node) return;
    log = log.child({ runtimeId: node.runtimeId });
    log.info("run.dispatched");
    stage = "connect";
    deadlines = watchExecution(controller);
    dispatchedAt = performance.now();
    const response = await startExecution(node, input, controller.signal);
    if (response.type === "not_started") {
      log.info({ reason: response.reason }, "agent.not_started");
      await rejectDispatch(lease, node.runtimeId);
      return;
    }
    stage = "stream";
    if (input.target && !input.externalTask && !controller.signal.aborted)
      relaySteering(lease, node, controller.signal, log);
    const steps = new Map<string, Step>();
    let currentItem: string | undefined;
    let hasAnswer = false;
    let mountedAllowed = false;

    async function recordContext(report: ContextReport) {
      // Measure at the control plane. Later usage and compaction reports must retain this value.
      context = { ...report, queueMs: lease.queueAgeMs, historyReadMs, firstOutputMs };
      return updateContext(lease, context);
    }
    for await (const event of response.events) {
      deadlines.onEvent();
      if (event.type === "delta" || event.type === "thinking.delta") {
        if (event.type === "delta" && firstOutputMs === undefined && event.text) {
          firstOutputMs = Math.round(performance.now() - dispatchedAt);
          if (context && !(await recordContext(context))) return;
        }
        await deltas.feed(event.type, event.text);
        if (event.type === "delta") hasAnswer = true;
        continue;
      }
      await deltas.boundary();
      controller.signal.throwIfAborted();
      if (event.type === "mount.request") {
        if (
          mountedAllowed ||
          !node.sandboxScope ||
          !node.storageScope ||
          !(await authorizeMount(lease, node.runtimeId, node.storageScope))
        )
          throw Error("Mount denied");
        await sendPermit(node, id, event.id, controller.signal);
        mountedAllowed = true;
        continue;
      }
      if (event.type === "sandbox") {
        if (input.target?.cloud?.storage === "agenticfs" && !mountedAllowed)
          throw Error("Unauthorized mount");
        if (
          !input.target?.cloud ||
          !node.sandboxScope ||
          event.sandbox.sandboxScope !== node.sandboxScope ||
          !(await recordSandbox(lease, event.sandbox))
        )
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
        if (!(await recordContext(event.context))) return;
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
        if (event.step.approval?.status === "pending" && previous?.approval?.status !== "pending")
          void relayApproval(lease, node, id, controller.signal, log);
        continue;
      }
      if (event.type === "error") {
        deadlines.stop();
        const reason = agentFailureReason(event);
        await finish(lease, "FAILED", reason);
        log.warn({ reason }, "run.failed");
        return;
      }
      if (event.type === "thinking") {
        await markThinking(lease, event.timing.durationMs);
        continue;
      }
      if (event.type === "done") {
        if (
          !hasAnswer ||
          Boolean(event.publication) !==
            Boolean(input.target && input.target.harness !== externalHarness)
        )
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
    clearTimeout(guard);
    if (dispatchedAt !== undefined)
      log.info(
        {
          executionMs: Math.round(performance.now() - dispatchedAt),
          firstOutputMs,
          stage,
          queueMs: lease.queueAgeMs,
          historyReadMs,
          totalMs:
            lease.queueAgeMs === undefined
              ? undefined
              : Math.round(lease.queueAgeMs + performance.now() - claimedAt),
          workspacePrepareMs: context?.workspacePrepareMs,
          harnessInitMs: context?.harnessInitMs,
          contextRestoreMs: context?.contextRestoreMs,
          modelFirstEventMs: context?.modelFirstEventMs,
          llmTtftMs: context?.llmTtftMs,
        },
        "run.execution",
      );
    controller.abort();
    if (running.get(id) === controller) running.delete(id);
  }
}
