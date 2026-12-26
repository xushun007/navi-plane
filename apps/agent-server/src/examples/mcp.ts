import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

export function exampleServer() {
  return createServer(async (req, res) => {
    if (
      req.url !== "/mcp" ||
      (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
    ) {
      res.writeHead(403).end();
      return;
    }
    const server = new McpServer({ name: "sample", version: "1.0.0" });
    server.registerTool(
      "lookup",
      {
        description: "Look up a term in the local Navi glossary.",
        inputSchema: { term: z.string().min(1).max(80) },
      },
      ({ term }) => ({
        content: [
          {
            type: "text",
            text:
              term.toLowerCase() === "navi"
                ? "Navi Plane coordinates agents, sessions and runs."
                : "Unknown term",
          },
        ],
      }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  exampleServer().listen(4590, "127.0.0.1", () =>
    console.log("MCP listening at http://127.0.0.1:4590/mcp"),
  );
}
