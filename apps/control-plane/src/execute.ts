import { agentEvent, capabilities, type Execution, type Step } from "@navi/protocol";
import { append, finish, markThinking, succeed, updateSteps } from "./store.ts";

const endpoint = process.env.AGENT_URL || "http://127.0.0.1:4312";
const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`,
};
const running = new Map<string, AbortController>();

export async function agentCapabilities() {
  const res = await fetch(`${endpoint}/capabilities`, {
    headers,
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error("Agent unavailable");
  return capabilities.parse(await res.json());
}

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

export async function execute(id: string, input: Execution) {
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const response = await fetch(`${endpoint}/execute`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...input, runId: id }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]),
    });
    if (!response.ok || !response.body) throw new Error("Agent unavailable");
    let length = 0;
    const steps = new Map<string, Step>();
    let hasAnswer = false;
    for await (const event of readEvents(response.body)) {
      if (event.type === "step") {
        steps.set(event.step.id, event.step);
        if (steps.size > 32) throw new Error("Too many steps");
        await updateSteps(id, [...steps.values()]);
        continue;
      }
      if (event.type === "error") {
        await finish(id, "FAILED", event.reason);
        return;
      }
      if (event.type === "thinking") {
        await markThinking(id, event.timing.durationMs);
        continue;
      }
      if (event.type === "done") {
        if (!hasAnswer || Boolean(event.sdkId) !== Boolean(input.target))
          throw new Error("Invalid completion");
        await succeed(id, event.sdkId, event.usage, event.artifacts);
        return;
      }
      if (event.type === "delta") hasAnswer = true;
      length += event.text.length;
      if (length > 128000) throw new Error("Response too large");
      const rows = await append(id, event.text, event.type);
      if (!rows.length) return;
    }
    throw new Error("Incomplete response");
  } catch {
    await finish(id, "FAILED");
  } finally {
    controller.abort();
    running.delete(id);
  }
}
