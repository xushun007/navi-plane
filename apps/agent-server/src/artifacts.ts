import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { type Artifact, artifact } from "@navi/protocol";
export const saveName = "mcp__navi__save_file";

export function fileTool(signal: AbortSignal) {
  const files: Artifact[] = [];
  const server = createSdkMcpServer({
    name: "navi",
    tools: [
      tool(
        "save_file",
        "Create a downloadable UTF-8 .md, .txt, .csv, .json or .html file in this reply. Supply a plain filename and the full file content.",
        artifact.shape,
        async (args) => {
          const parsed = artifact.safeParse(args);
          if (
            signal.aborted ||
            !parsed.success ||
            files.length >= 5 ||
            files.some((file) => file.name === args.name)
          )
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Cannot save file. Check the file name, type, size and count.",
                },
              ],
            };
          files.push(parsed.data);
          return { content: [{ type: "text", text: "File prepared for download." }] };
        },
      ),
    ],
  });
  return { server, files };
}
