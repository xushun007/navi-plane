import { createHash, randomUUID } from "node:crypto";
import type { AgentEvent } from "@navi/protocol/internal";
import type { Step } from "@navi/protocol/public";
import { z } from "zod";
import { safeName } from "../../tools/bash/bash-display.ts";
import { defineTool, type ToolDefinition } from "../../tools/definition.ts";
import type { Runtime } from "../../tools/runtime.ts";

export function codexTools(runtime: Runtime, signal: AbortSignal) {
  const { external, updates, downloads, skills } = runtime;
  const catalog = new Map<string, { key: string; tool: ToolDefinition }>();
  for (const group of runtime.groups)
    for (const tool of group.tools) {
      const key = `${group.name}.${tool.name}`;
      // App Server reserves mcp__ for native servers. Keep platform keys for policy and audit.
      let name = external.names.includes(key) ? `ext__${group.name}__${tool.name}` : tool.name;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name))
        name = `ext_${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
      if (catalog.has(name)) throw new Error("Duplicate dynamic tool");
      catalog.set(name, { key, tool });
    }
  const names = skills.map((s) => s.profile.name);
  if (names.length) {
    const tool = defineTool(
      "Skill",
      "Load an available skill by exact name.",
      { skill: z.enum(names) },
      async ({ skill }) => {
        const binding = skills.find((s) => s.profile.name === skill);
        return {
          isError: !binding,
          content: [{ type: "text", text: binding?.content ?? "Skill unavailable" }],
        };
      },
    );
    catalog.set(tool.name, { key: "Skill", tool });
  }
  const specs = [...catalog].map(([name, { tool }]) => ({
    type: "function",
    name,
    description: tool.description,
    inputSchema: z.toJSONSchema(z.strictObject(tool.shape), { io: "input" }),
  }));
  const seen = new Set<string>();
  async function* invoke(
    call: { callId: string; tool: string; arguments: unknown },
    respond: (result: object) => void,
  ): AsyncGenerator<AgentEvent> {
    const entry = catalog.get(call.tool);
    if (!entry || seen.has(call.callId)) throw new Error("Unexpected Codex tool");
    const { tool, key } = entry;
    const { callId, arguments: args } = call;
    seen.add(callId);
    const action =
      key === "Skill"
        ? {
            tool: "skill" as const,
            name: z.object({ skill: z.enum(names) }).safeParse(args).data?.skill,
          }
        : runtime.describe(key, args);
    if (!action) throw new Error("Unknown capability");
    const step: Step = { id: randomUUID(), status: "running", phase: "executing", ...action };
    if (step.name && !safeName(step.name)) delete step.name;
    yield { type: "step", step: { ...step } };
    const stop = new AbortController();
    const abort = AbortSignal.any([signal, stop.signal]);
    async function* execute() {
      // Register the approval waiter only once the progress observer is listening.
      await Promise.resolve();
      abort.throwIfAborted();
      if (external.guarded.has(key)) {
        const parsed = z.record(z.string(), z.unknown()).safeParse(args);
        if (!parsed.success || !(await runtime.authorize(callId, key, parsed.data, step, abort))) {
          yield {
            isError: true,
            content: [{ type: "text" as const, text: "Tool not authorized. Do not retry." }],
          };
          return;
        }
      }
      abort.throwIfAborted();
      yield await tool.invoke(args, { signal: abort, callId });
    }
    const stream = downloads.observe(execute());
    try {
      while (true) {
        const event = await stream.next();
        const notifications = updates.splice(0);
        yield* notifications;
        if (event.done) break;
        const result = event.value;
        if (result === null) {
          if (!notifications.length) yield { type: "tool.progress" };
          continue;
        }
        signal.throwIfAborted();
        yield await runtime.finish(step, callId, result.content, !!result.isError);
        respond({
          success: !result.isError,
          contentItems: result.content.map(({ text }) => ({ type: "inputText", text })),
        });
      }
    } finally {
      stop.abort();
      await stream.return(undefined);
    }
  }
  return { specs, invoke, files: runtime.files };
}
