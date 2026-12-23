import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, Execution } from "@navi/protocol";
import type { Provider } from "./config.ts";
import { summarize } from "./usage.ts";

export async function* claude(
  input: Execution,
  abortController: AbortController,
  provider: Provider,
): AsyncGenerator<AgentEvent> {
  const key = provider.key;
  if (!key) throw new Error("Missing API key");
  const home = resolve(process.env.NAVI_DATA_DIR || ".local/sessions", input.sessionId);
  const cwd = resolve(home, "workspace");
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const stream = query({
    prompt: input.text,
    options: {
      abortController,
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CLAUDE_CONFIG_DIR: resolve(home, ".claude"),
        ANTHROPIC_API_KEY: key,
        ANTHROPIC_BASE_URL: provider.baseURL,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      },
      model: provider.model,
      systemPrompt: "You are Navi, a helpful assistant. Reply in the language of the user.",
      tools: [],
      permissionMode: "dontAsk",
      strictMcpConfig: true,
      settingSources: [],
      maxTurns: 1,
      includePartialMessages: true,
      persistSession: true,
      // Only publish a new transcript after a successful turn.
      ...(input.resume ? { resume: input.resume, forkSession: true } : {}),
    },
  });
  let hasOutput = false;
  let thinkingStart: number | undefined;
  let thinkingMs = 0;
  let thinkingIndex: number | undefined;
  try {
    for await (const message of stream) {
      if (message.type === "stream_event") {
        const event = message.event;
        if (event.type === "content_block_start" && event.content_block.type === "thinking") {
          thinkingIndex = event.index;
          thinkingStart = performance.now();
          yield { type: "thinking", timing: { durationMs: null } };
        }
        // Only provider-visible thinking deltas. Exclude signatures, redacted blocks and tool data.
        if (
          event.type === "content_block_delta" &&
          event.index === thinkingIndex &&
          event.delta.type === "thinking_delta" &&
          event.delta.thinking
        ) {
          yield { type: "thinking.delta", text: event.delta.thinking };
        }
        if (
          event.type === "content_block_stop" &&
          event.index === thinkingIndex &&
          thinkingStart !== undefined
        ) {
          thinkingIndex = undefined;
          thinkingMs += Math.round(performance.now() - thinkingStart);
          thinkingStart = undefined;
          yield { type: "thinking", timing: { durationMs: thinkingMs } };
        }
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta" &&
          event.delta.text
        ) {
          hasOutput = true;
          yield { type: "delta", text: event.delta.text };
        }
      }
      if (message.type === "result") {
        if (message.subtype !== "success" || message.is_error)
          throw new Error("Claude request failed");
        if (!hasOutput && message.result) yield { type: "delta", text: message.result };
        if (!hasOutput && !message.result) throw new Error("Empty response");
        yield {
          type: "done",
          sdkId: message.session_id,
          usage: summarize(message.usage, provider.pricing),
        };
        return;
      }
    }
    throw new Error("No SDK result");
  } finally {
    stream.close();
  }
}
