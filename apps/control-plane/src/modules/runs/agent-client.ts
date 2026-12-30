import { randomUUID } from "node:crypto";
import {
  agentEvent,
  dispatchHeader,
  dispatchRejection,
  type Execution,
  mountPermit,
  rejectionStatus,
  workspaceProbeResult,
} from "@navi/protocol/internal";
import { bodyLimit } from "@navi/protocol/public";
import type { NodeInfo } from "../../domain/scheduling.ts";
import { headers } from "../scheduling/registry.ts";

// A transport failure or a replaced process cannot attest to storage loss.
// Such nodes are skipped this round, never treated as a positive probe.
export async function* checkWorkspaces(nodes: NodeInfo[], input: Execution, signal: AbortSignal) {
  if (!input.workspaceVersion && !input.workCheckpoint) {
    yield { nodes, partial: false };
    return;
  }
  // Preserve registry order for near-simultaneous replies. A failed reservation
  // resumes the same probes, so a busy fast node cannot starve slower peers.
  const stop = new AbortController();
  const snapshot: NodeInfo[] = nodes.map((node) => ({ ...node, workspaceState: "unknown" }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onReady!: () => void;
  const early = new Promise<void>((resolve) => {
    onReady = () => {
      timer ??= setTimeout(resolve, 40);
    };
  });
  const all = probeAll(nodes, input, AbortSignal.any([signal, stop.signal]), (index, node) => {
    snapshot[index] = node;
    if (!stop.signal.aborted && node.workspaceState === "ready" && node.active < node.capacity)
      onReady();
  });
  try {
    const completed = await Promise.race([all, early]);
    if (!completed && !signal.aborted) yield { nodes: snapshot.slice(), partial: true };
    if (!signal.aborted) yield { nodes: completed || (await all), partial: false };
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
async function probeAll(
  nodes: NodeInfo[],
  input: Execution,
  signal: AbortSignal,
  report: (index: number, node: NodeInfo) => void,
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
  return Promise.all(
    nodes.map(async (node, index): Promise<NodeInfo> => {
      try {
        const response = await fetch(`${node.endpoint}/workspace/probe`, {
          method: "POST",
          headers,
          redirect: "error",
          signal: timeout,
          body: JSON.stringify({
            runtimeId: node.runtimeId,
            sessionId: input.workspaceKey ?? input.sessionId,
            transcriptVersion: input.transcriptVersion,
            workspaceVersion: input.workspaceVersion,
            workCheckpoint: input.workCheckpoint ?? null,
          }),
        });
        if (response.ok && response.body) {
          const proof = workspaceProbeResult.parse(await readReceipt(response.body));
          if (proof.runtimeId === node.runtimeId) {
            const checked = { ...node, workspaceState: proof.state };
            report(index, checked);
            return checked;
          }
        } else await response.body?.cancel();
      } catch {
        // No evidence for this node. Respect the existing queue deadline.
      }
      return { ...node, workspaceState: "unknown" };
    }),
  );
}

export async function sendPermit(node: NodeInfo, runId: string, id: string, signal: AbortSignal) {
  const response = await fetch(`${node.endpoint}/mount-permit`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(mountPermit.parse({ runtimeId: node.runtimeId, runId, id })),
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  if (response.status !== 204) throw Error("Unconfirmed mount authorization");
}
// Never retry here. A missing, malformed or unrelated receipt leaves execution uncertain.
export async function startExecution(node: NodeInfo, input: Execution, signal: AbortSignal) {
  const dispatchId = randomUUID();
  const response = await fetch(`${node.endpoint}/execute`, {
    method: "POST",
    headers: { ...headers, [dispatchHeader]: dispatchId },
    redirect: "error",
    body: JSON.stringify({
      ...input,
      runtimeId: node.runtimeId,
      storageScope: input.target?.cloud?.storage === "agenticfs" ? node.storageScope : undefined,
    }),
    signal,
  });
  if (!response.body) throw new Error("Missing agent response");
  if (response.ok) return { type: "stream" as const, events: readEvents(response.body) };
  const parsed = dispatchRejection.safeParse(await readReceipt(response.body));
  if (!parsed.success) throw new Error("Invalid dispatch receipt");
  const receipt = parsed.data;
  if (
    receipt.dispatchId !== dispatchId ||
    receipt.runId !== input.runId ||
    receipt.runtimeId !== node.runtimeId ||
    rejectionStatus[receipt.reason] !== response.status
  )
    throw new Error("Unconfirmed dispatch outcome");
  return receipt;
}

async function readReceipt(body: NonNullable<Response["body"]>): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > 1024) throw new Error("Invalid dispatch receipt");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Invalid dispatch receipt");
  }
}

export class OversizedEvent extends Error {}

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
