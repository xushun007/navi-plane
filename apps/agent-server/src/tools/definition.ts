import { z } from "zod";

export type ToolContext = { callId?: string; signal?: AbortSignal };
type ToolResult = { isError?: boolean; content: { type: "text"; text: string }[] };
export interface ToolDefinition {
  name: string;
  description: string;
  shape: Record<string, z.ZodType>;
  invoke(input: unknown, context?: ToolContext): Promise<ToolResult>;
}
export type ToolGroup = { name: string; tools: ToolDefinition[] };

// Validate at the common entry point even when a harness skips schema validation.
export function defineTool<S extends Record<string, z.ZodType>>(
  name: string,
  description: string,
  shape: S,
  run: (args: z.output<z.ZodObject<S>>, context: ToolContext) => Promise<ToolResult>,
): ToolDefinition {
  const schema = z.strictObject(shape);
  return {
    name,
    description,
    shape,
    async invoke(input, context = {}) {
      const parsed = schema.safeParse(input);
      if (!parsed.success || context.signal?.aborted)
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: context.signal?.aborted ? "Tool call cancelled." : "Invalid tool arguments.",
            },
          ],
        };
      return run(parsed.data, context);
    },
  };
}
