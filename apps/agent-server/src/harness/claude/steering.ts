import { randomUUID } from "node:crypto";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@navi/protocol/internal";
import type { SteerInput } from "@navi/protocol/public";
import { z } from "zod";

// SDK 0.3.355 includes the consumed UUIDs on requesting status frames even though
// SDKStatusMessage doesn't declare them. Older producers can still confirm via result.
const requesting = z.object({ user_message_uuids: z.array(z.string()) });

export function liveInput(inbox: AsyncIterable<SteerInput>) {
  const pending = new Map<string, string>();
  const submitted = new Set<string>();
  let requestingIds: string[] = [];
  let closed = false;
  let wake: (() => void) | undefined;

  async function* prompts(initial: AsyncIterable<SDKUserMessage>): AsyncGenerator<SDKUserMessage> {
    for await (const message of initial) yield { ...message, uuid: randomUUID() };
    const source = inbox[Symbol.asyncIterator]();
    try {
      while (!closed) {
        const stop = new Promise<null>((resolve) => {
          wake = () => resolve(null);
        });
        const entry = await Promise.race([source.next(), stop]);
        wake = undefined;
        if (closed || !entry || entry.done) return;
        const { id, text } = entry.value;
        if (submitted.has(id)) continue;
        submitted.add(id);
        const uuid = randomUUID();
        pending.set(uuid, id);
        yield {
          type: "user",
          uuid,
          parent_tool_use_id: null,
          message: { role: "user", content: text },
          client_composed: true,
          priority: "next",
          // Fold into a tool continuation only. The default starts another paid
          // turn if the current response ends before the message is consumed.
          shouldQuery: false,
        };
      }
    } finally {
      // An async generator may be blocked in next() until the outer HTTP stream ends.
      void source.return?.().catch(() => {});
    }
  }
  function* observe(message: SDKMessage): Generator<AgentEvent> {
    if (
      message.type === "system" &&
      message.subtype === "status" &&
      message.status === "requesting"
    ) {
      requestingIds = requesting.safeParse(message).data?.user_message_uuids ?? [];
      return;
    }
    if (message.type === "result") close();
    if (!pending.size) return;
    let echoed =
      message.type === "assistant" || message.type === "stream_event" || message.type === "result"
        ? (message.user_message_uuids ??
          (message.user_message_uuid ? [message.user_message_uuid] : []))
        : [];
    if (message.type === "stream_event" && message.event.type === "message_start") {
      // A pre-request status alone is not evidence of a model response.
      echoed = [...echoed, ...requestingIds];
      requestingIds = [];
    }
    for (const uuid of echoed) {
      const id = pending.get(uuid);
      if (!id) continue;
      pending.delete(uuid);
      yield { type: "steering", id, status: "applied" };
    }
  }
  function close() {
    closed = true;
    wake?.();
  }
  return { prompts, observe, close, hasPending: () => pending.size > 0 };
}
