import { randomUUID } from "node:crypto";
import type { AgentEvent, Execution } from "@navi/protocol/internal";
import { fileName, type Step } from "@navi/protocol/public";
import { z } from "zod";
import { fileTool } from "../../tools/artifacts.ts";
import { projectTools } from "../../tools/project-tools.ts";

export function codexTools(input: Execution, signal: AbortSignal) {
  const project = input.projectSource ? projectTools(input.projectSource, signal) : undefined;
  const storage = fileTool(signal);
  const group = (project ?? storage).group;
  const specs = group.tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    inputSchema: z.toJSONSchema(z.strictObject(tool.shape)),
  }));
  const seen = new Set<string>();
  async function* invoke(
    call: { callId: string; tool: string; arguments: unknown },
    respond: (result: object) => void,
  ): AsyncGenerator<AgentEvent> {
    const tool = group.tools.find((t) => t.name === call.tool);
    if (!tool || seen.has(call.callId)) throw new Error("Unexpected Codex tool");
    seen.add(call.callId);
    const name = z.object({ name: fileName }).safeParse(call.arguments);
    const step: Step = {
      id: randomUUID(),
      status: "running",
      tool: "save",
      name: name.data?.name,
      ...project?.describe(`project.${call.tool}`, call.arguments),
    };
    yield { type: "step", step };
    const result = await tool.invoke(call.arguments, { signal, callId: call.callId });
    signal.throwIfAborted();
    respond({
      success: !result.isError,
      contentItems: result.content.map(({ text }) => ({ type: "inputText", text })),
    });
    yield { type: "step", step: { ...step, status: result.isError ? "failed" : "success" } };
  }
  return { specs, invoke, files: () => project?.changes() ?? storage.files };
}
