import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, Execution } from "@navi/protocol";
import type { Provider } from "./config.ts";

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
  let output = "";
  try {
    for await (const message of stream) {
      if (message.type === "stream_event") {
        const event = message.event;
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta" &&
          event.delta.text
        ) {
          output += event.delta.text;
          yield { type: "delta", text: event.delta.text };
        }
      }
      if (message.type === "result") {
        if (message.subtype !== "success" || message.is_error)
          throw new Error("Claude request failed");
        if (!output && message.result) yield { type: "delta", text: message.result };
        if (!output && !message.result) throw new Error("Empty response");
        yield { type: "done", sdkId: message.session_id };
        return;
      }
    }
    throw new Error("No SDK result");
  } finally {
    stream.close();
  }
}
