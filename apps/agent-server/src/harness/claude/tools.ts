import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ToolContext, ToolGroup } from "../../tools/definition.ts";

const metadata = z.object({ _meta: z.object({ "claudecode/toolUseId": z.string() }) });
function context(extra: unknown): ToolContext {
  const callId = metadata.safeParse(extra).data?._meta["claudecode/toolUseId"];
  const signal =
    extra && typeof extra === "object" && "signal" in extra && extra.signal instanceof AbortSignal
      ? extra.signal
      : undefined;
  return { callId, signal };
}

export function registerTools(groups: ToolGroup[]) {
  const servers: Record<string, McpSdkServerConfigWithInstance> = {};
  const names = new Map<string, string>();
  for (const group of groups) {
    if (Object.hasOwn(servers, group.name)) throw Error("Duplicate tool group");
    const tools = group.tools.map((definition) => {
      const key = `mcp__${group.name}__${definition.name}`;
      if (names.has(key)) throw Error("Duplicate tool name");
      names.set(key, `${group.name}.${definition.name}`);
      return tool(definition.name, definition.description, definition.shape, (args, extra) =>
        definition.invoke(args, context(extra)),
      );
    });
    servers[group.name] = createSdkMcpServer({ name: group.name, tools });
  }
  return { servers, names };
}
