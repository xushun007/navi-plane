import type { AgentEvent, Execution } from "@navi/protocol/internal";
import { plan, usage } from "@navi/protocol/public";
import { z } from "zod";

const message = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("plan"), plan: plan.min(1) }),
  z.strictObject({
    type: z.literal("result"),
    answer: z
      .string()
      .max(65536)
      .refine((v) => v.trim().length > 0 && !/[\0\p{Cs}]/u.test(v)),
    usage: usage.optional(),
  }),
]);

// The external service can report plans and a final answer, never platform events.
async function* records(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let remaining = 512 * 1024;
  for await (const chunk of body) {
    remaining -= chunk.byteLength;
    if (remaining < 0) throw Error("External response too large");
    pending += decoder.decode(chunk, { stream: true });
    let end = pending.indexOf("\n");
    while (end >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.trim()) yield message.parse(JSON.parse(line));
      end = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.trim()) yield message.parse(JSON.parse(pending));
}

export async function* external(
  input: Execution,
  binding: { endpoint: string; token: string },
  signal: AbortSignal,
): AsyncGenerator<AgentEvent> {
  const { runId, externalTask, target } = input;
  if (!runId || !externalTask || !target?.agent || input.pinnedSource) {
    yield { type: "error", reason: "unavailable" };
    return;
  }
  try {
    const response = await fetch(binding.endpoint, {
      method: "POST",
      signal,
      redirect: "error",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/x-ndjson",
        Authorization: `Bearer ${binding.token}`,
        "Idempotency-Key": runId,
      },
      body: JSON.stringify({
        protocol: "navi-task-v1",
        agentId: target.agent.id,
        version: target.model,
        runId,
        ...externalTask,
        text: input.text,
        files: input.files ?? [],
      }),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw Error("External request rejected");
    }
    let last = "";
    for await (const event of records(response.body)) {
      signal.throwIfAborted();
      if (event.type === "plan") {
        const next = JSON.stringify(event.plan);
        if (last !== next) yield event;
        last = next;
        continue;
      }
      yield { type: "delta", text: event.answer };
      yield { type: "done", publication: null, usage: event.usage };
      return;
    }
  } catch {
    // Do not expose remote response bodies, transport diagnostics or credentials.
    signal.throwIfAborted();
  }
  yield { type: "error", reason: "external_agent" };
}
