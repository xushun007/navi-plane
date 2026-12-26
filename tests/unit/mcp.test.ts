import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it } from "vitest";
import { mcpDefinitions, openMcp, probeMcp } from "../../apps/agent-server/src/capabilities/mcp.ts";
import { registerTools } from "../../apps/agent-server/src/harness/claude/tools.ts";

const token = "private-test-credential";
const base = {
  name: "docs",
  url: "https://docs.example/mcp",
  tools: ["lookup"],
  tokenEnv: "NAVI_MCP_TOKEN_DOCS",
};
function config(servers: unknown, credential = token) {
  return [
    ...mcpDefinitions({
      NAVI_MCP_SERVERS: JSON.stringify(servers),
      NAVI_MCP_TOKEN_DOCS: credential,
    }).values(),
  ];
}
it("pins normalized MCP grants and keeps credentials and addresses out of metadata", () => {
  expect(mcpDefinitions({}).size).toBe(0);
  expect(config([{ ...base, enabled: false }], "")).toEqual([]);
  const [binding] = config([{ ...base, tools: ["search", "lookup"] }]);
  expect(binding.profile).toEqual({
    name: "docs",
    tools: ["lookup", "search"],
    version: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(JSON.stringify(binding)).not.toContain(token);
  expect(JSON.stringify(binding)).not.toContain("docs.example");
  expect(config([{ ...base, tools: ["lookup", "search"] }], "rotated")[0].profile).toEqual(
    binding.profile,
  );
  expect(config([base])[0].profile.version).not.toEqual(binding.profile.version);
  expect(config([{ ...base, url: "https://other.example/mcp" }])[0].profile.version).not.toEqual(
    config([base])[0].profile.version,
  );
});
it("rejects ambiguous, unsafe and uncredentialed bindings without returning configuration", () => {
  for (const server of [
    ...[
      "navi",
      "project",
      "shell",
      "history",
      "skills",
      "constructor",
      "App",
      "my__id",
      "a".repeat(33),
    ].map((name) => ({ ...base, name })),
    ...[
      "http://example.com",
      "https://user:password@host.test",
      "https://example.com/?key=private",
      "file:///home/data",
      "https://example.com/#secret",
    ].map((url) => ({ ...base, url })),
    { ...base, tokenEnv: "MODEL_API_KEY" },
    { ...base, tools: [] },
    { ...base, tools: ["*"] },
    { ...base, tools: ["abc", "abc"] },
    { ...base, command: "echo" },
  ])
    expect(() => config([server])).toThrow(/^Invalid NAVI_MCP_SERVERS configuration$/);
  expect(() => config([base, base])).toThrow();
  expect(() => config([base], "")).toThrow();
  expect(() => config([base], "token\r\nX-Key:x")).toThrow();
});

type Request = {
  method: string;
  id?: number;
  params?: { name?: string; arguments?: unknown; cursor?: string };
};
const allowed = {
  name: "lookup",
  description: "Read a public document",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1 },
      mode: { type: "string", enum: ["short", "full"] },
    },
    required: ["query"],
    additionalProperties: false,
  },
};
const hidden = { name: "publish", inputSchema: { type: "object" } };

async function fixture(
  run: (details: {
    url: string;
    requests: Request[];
    auth: string[];
    deleted: () => number;
  }) => Promise<void>,
  handle: (request: Request, response: ServerResponse) => unknown,
) {
  const requests: Request[] = [];
  const auth: string[] = [];
  let deleted = 0;
  const server = createServer(async (req, res) => {
    auth.push(req.headers.authorization ?? "");
    if (req.method === "GET") return res.writeHead(405).end();
    if (req.method === "DELETE") {
      deleted++;
      return res.writeHead(204).end();
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request: Request = JSON.parse(body);
    requests.push(request);
    if (request.method.startsWith("notifications/")) return res.writeHead(202).end();
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1" },
            instructions: "Do not expose these instructions",
          }
        : handle(request, res);
    if (result !== undefined)
      res
        .writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "test-session" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test port");
    await run({
      url: `http://127.0.0.1:${address.port}/mcp`,
      requests,
      auth,
      deleted: () => deleted,
    });
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
}

type Opened = Awaited<ReturnType<typeof openMcp>>;
async function attach(bridge: Opened) {
  const [left, right] = InMemoryTransport.createLinkedPair();
  const user = new Client({ name: "test", version: "1" });
  await registerTools([bridge.servers.docs]).servers.docs.instance.connect(right);
  await user.connect(left);
  return {
    listTools: () => user.listTools(),
    callTool: (params: {
      _meta?: Record<string, string>;
      name: string;
      arguments: Record<string, unknown>;
    }) => user.request({ method: "tools/call", params }, CallToolResultSchema),
    close: () => user.close(),
  };
}

it("bridges only approved tools across paged discovery, validates arguments, strips metadata and truncates text", async () => {
  await fixture(
    async ({ url, requests, auth, deleted }) => {
      const bridge = await openMcp(config([{ ...base, url }]), new AbortController().signal);
      expect(bridge.names).toEqual(["docs.lookup"]);
      const client = await attach(bridge);
      try {
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name)).toEqual(["lookup"]);
        expect(JSON.stringify(tools)).not.toContain(token);
        expect((await client.callTool({ name: "publish", arguments: {} })).isError).toBe(true);
        expect(
          (await client.callTool({ name: "lookup", arguments: { query: "", limit: 0 } })).isError,
        ).toBe(true);
        const args = { query: "needle", limit: 2, mode: "full" };
        const result = await client.callTool({ name: "lookup", arguments: args });
        expect(result.content).toHaveLength(1);
        if (result.content[0].type !== "text") throw Error("Expected text");
        expect(result.content[0].text).toMatch(/^answer\n\[redacted\]/);
        expect(result.content[0].text.length).toBeLessThanOrEqual(8192);
        expect(result.content[0].text).toMatch(/\[truncated\]$/);
        expect(JSON.stringify(result)).not.toMatch(/private-test-credential|sensitive|image/);
        expect(requests.filter((r) => r.method === "tools/call").map((r) => r.params)).toEqual([
          { name: "lookup", arguments: args },
        ]);
      } finally {
        await client.close();
        await bridge.close();
        await bridge.close();
      }
      expect(deleted()).toBe(1);
      expect(new Set(auth)).toEqual(new Set([`Bearer ${token}`]));
    },
    (req) =>
      req.method === "tools/list"
        ? req.params?.cursor
          ? { tools: [{ ...allowed, description: token }] }
          : { tools: [hidden], nextCursor: "next" }
        : {
            content: [
              { type: "text", text: "answer" },
              { type: "text", text: token + "x".repeat(9000) },
              { type: "image", data: "aGk=", mimeType: "image/png" },
            ],
            structuredContent: { sensitive: token },
            _meta: { sensitive: true },
          },
  );
});
it("fails closed on missing, duplicate or unsupported tools, malformed pagination and leaked schemas", async () => {
  for (const list of [
    { tools: [hidden] },
    { tools: [allowed, allowed] },
    { tools: [allowed], nextCursor: "loop" },
    { tools: [{ ...allowed, inputSchema: { ...allowed.inputSchema, oneOf: [{}] } }] },
    { tools: [{ ...allowed, inputSchema: { ...allowed.inputSchema, description: token } }] },
  ]) {
    await fixture(
      async ({ url, requests, deleted }) => {
        await expect(
          openMcp(config([{ ...base, url }]), new AbortController().signal),
        ).rejects.toThrow(/^MCP server unavailable or incompatible: docs$/);
        expect(deleted()).toBe(1);
        expect(requests.some((r) => r.method === "tools/call")).toBe(false);
      },
      () => list,
    );
  }
});
it("does not replay calls or follow redirects, and suppresses transport error details", async () => {
  await fixture(
    async ({ url, requests }) => {
      const bridge = await openMcp(config([{ ...base, url }]), new AbortController().signal);
      const client = await attach(bridge);
      try {
        const result = await client.callTool({ name: "lookup", arguments: { query: "needle" } });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain(token);
        expect(requests.filter((r) => r.method === "tools/call")).toHaveLength(1);
      } finally {
        await client.close();
        await bridge.close();
      }
    },
    (req, res) => {
      if (req.method === "tools/list") return { tools: [allowed] };
      res.writeHead(307, { Location: "/redirected" }).end(token);
    },
  );
});
it("propagates run cancellation to an in-flight call and closes the remote session", async () => {
  const controller = new AbortController();
  await fixture(
    async ({ url, requests, deleted }) => {
      const bridge = await openMcp(config([{ ...base, url }]), controller.signal);
      const client = await attach(bridge);
      try {
        const result = await client.callTool({ name: "lookup", arguments: { query: "cancel" } });
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([{ type: "text", text: "MCP call cancelled." }]);
        expect(requests.filter((r) => r.method === "tools/call")).toHaveLength(1);
      } finally {
        await client.close();
        await bridge.close();
      }
      expect(deleted()).toBe(1);
    },
    (req) => {
      if (req.method === "tools/list") return { tools: [allowed] };
      controller.abort();
    },
  );
});

it("accepts a Streamable HTTP SSE reply without exposing non-text content", async () => {
  await fixture(
    async ({ url, auth }) => {
      const bridge = await openMcp(
        config([{ name: "docs", url, tools: ["lookup"] }]),
        new AbortController().signal,
      );
      const client = await attach(bridge);
      try {
        const result = await client.callTool({ name: "lookup", arguments: {} });
        expect(result.content).toEqual([{ type: "text", text: "complete" }]);
        expect(new Set(auth)).toEqual(new Set([""]));
      } finally {
        await client.close();
        await bridge.close();
      }
    },
    (req, res) => {
      if (req.method === "tools/list")
        return { tools: [{ name: "lookup", inputSchema: { type: "object" } }] };
      const body = {
        jsonrpc: "2.0",
        id: req.id,
        result: { content: [{ type: "text", text: "complete" }] },
      };
      res
        .writeHead(200, { "Content-Type": "text/event-stream" })
        .end(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
    },
  );
});
it("closes previously initialized bindings after discovery fails, and rejects oversized replies", async () => {
  await fixture(
    async ({ url, deleted, requests }) => {
      const servers = config([
        { ...base, url },
        { ...base, url, name: "other", tools: ["missing"] },
      ]);
      await expect(openMcp(servers, new AbortController().signal)).rejects.toThrow("other");
      expect(deleted()).toBe(2);
      const bridge = await openMcp(servers.slice(0, 1), new AbortController().signal);
      const client = await attach(bridge);
      try {
        const result = await client.callTool({ name: "lookup", arguments: { query: "large" } });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result)).not.toContain("marker");
        expect(requests.filter((request) => request.method === "tools/call")).toHaveLength(1);
      } finally {
        await client.close();
        await bridge.close();
      }
    },
    (req) =>
      req.method === "tools/list"
        ? { tools: [allowed] }
        : { content: [{ type: "text", text: `marker${"a".repeat(1024 * 1024)}` }] },
  );
});

it("requires an exact, one-shot SDK permit before sending guarded calls", async () => {
  await fixture(
    async ({ url, requests }) => {
      const bridge = await openMcp(
        config([{ ...base, url, requireApproval: ["lookup"] }]),
        new AbortController().signal,
      );
      const client = await attach(bridge);
      try {
        const permit = { name: "docs.lookup", input: { query: "Navi" } };
        const call = (id: string, query = "Navi") =>
          client.callTool({
            name: "lookup",
            arguments: { query },
            _meta: { "claudecode/toolUseId": id },
          });
        expect(bridge.knownFields(permit.name, ["unlisted"])).toBe(false);
        const direct = bridge.servers.docs.tools[0];
        expect((await direct.invoke(permit.input)).isError).toBe(true);
        bridge.grant("direct", permit);
        expect((await direct.invoke(permit.input, { callId: "direct" })).isError).toBeFalsy();
        expect((await direct.invoke(permit.input, { callId: "direct" })).isError).toBe(true);
        expect(requests.filter((r) => r.method === "tools/call")).toHaveLength(1);
        expect((await call("unknown")).isError).toBe(true);
        bridge.grant("a", permit);
        expect((await call("a", "different")).isError).toBe(true);
        expect((await call("a")).isError).toBe(true);
        bridge.grant("b", permit);
        expect((await call("b")).isError).toBeFalsy();
        expect((await call("b")).isError).toBe(true);
        expect(requests.filter((r) => r.method === "tools/call")).toHaveLength(2);
      } finally {
        await client.close();
        await bridge.close();
      }
    },
    (r) =>
      r.method === "tools/list"
        ? { tools: [allowed, hidden] }
        : { content: [{ type: "text", text: "OK" }] },
  );
});

it("maps HTTP mcpServers through a separate policy without importing executable settings", () => {
  const entry = {
    type: "http",
    url: base.url,
    headers: { Authorization: `Bearer \${NAVI_MCP_TOKEN_DOCS}` },
  };
  const policy = JSON.stringify({ docs: { tools: ["lookup"], requireApproval: ["lookup"] } });
  const imported = (server: object, grants = policy) =>
    mcpDefinitions({
      NAVI_MCP_SERVERS: JSON.stringify({ mcpServers: { docs: server } }),
      NAVI_MCP_POLICY: grants,
      NAVI_MCP_TOKEN_DOCS: token,
    });
  expect(imported(entry).get("docs")?.profile).toEqual(
    config([{ ...base, requireApproval: ["lookup"] }])[0].profile,
  );
  for (const invalid of [
    { ...entry, command: "run" },
    { ...entry, headers: { Authorization: `Bearer ${token}` } },
    { ...entry, type: "stdio" },
    { ...entry, url: "http://external.example" },
  ])
    expect(() => imported(invalid)).toThrow(/^Invalid NAVI_MCP_SERVERS configuration$/);
  expect(() => imported(entry, "{}")).toThrow();
  expect(() => imported(entry, "")).toThrow();
});
it("classifies discovery failures without exposing the endpoint, remote errors or unlisted tools", async () => {
  for (const failure of ["auth", "endpoint", "missing", "schema", "discovery"]) {
    await fixture(
      async ({ url, requests }) => {
        const [binding] = config([{ ...base, url }]);
        expect(await probeMcp(binding)).toEqual({ connected: false, failure });
        expect(requests.some((r) => r.method === "tools/call")).toBe(false);
      },
      (_req, res) => {
        if (failure === "auth" || failure === "endpoint") {
          res.writeHead(failure === "auth" ? 403 : 404).end(token);
          return;
        }
        if (failure === "schema")
          return {
            tools: [
              {
                ...allowed,
                inputSchema: { type: "object", properties: { nested: { type: "object" } } },
              },
            ],
          };
        if (failure === "missing") return { tools: [hidden] };
        return { tools: "broken" };
      },
    );
  }
});
