import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CallToolResultSchema,
  ListToolsResultSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { type McpFailure, type McpProbe, mcpProfile } from "@navi/protocol/public";
import { z } from "zod";

const reserved = new Set(["navi", "project", "history", "shell", "skills"]);
const name = mcpProfile.shape.name.refine(
  (n) => !reserved.has(n) && !Object.hasOwn(Object.prototype, n),
);
const identifier = mcpProfile.shape.tools.element.refine(
  (n) => !Object.hasOwn(Object.prototype, n) && n !== "prototype",
);
const definitions = z
  .array(
    z.strictObject({
      name,
      url: z.string().max(2048),
      tokenEnv: z
        .string()
        .regex(/^NAVI_MCP_TOKEN_[A-Z0-9_]+$/)
        .optional(),
      tools: z.array(identifier).min(1).max(16),
      requireApproval: mcpProfile.shape.requireApproval,
      toolSearch: mcpProfile.shape.toolSearch,
      enabled: z.boolean().default(true),
    }),
  )
  .max(8);

// A shared Claude config supplies transport settings only. Grants stay operator-owned.
function parseServers(raw: string, policy?: string) {
  const value: unknown = JSON.parse(raw);
  if (Array.isArray(value)) {
    if (policy) throw new Error();
    return definitions.parse(value);
  }
  const http = z.strictObject({
    type: z.literal("http"),
    url: z.string(),
    headers: z
      .strictObject({ Authorization: z.string().regex(/^Bearer \$\{NAVI_MCP_TOKEN_[A-Z0-9_]+\}$/) })
      .optional(),
  });
  const { mcpServers } = z.strictObject({ mcpServers: z.record(name, http) }).parse(value);
  const grants = z
    .record(name, definitions.element.omit({ name: true, url: true, tokenEnv: true }))
    .parse(JSON.parse(policy ?? "{}"));
  if (Object.keys(grants).length !== Object.keys(mcpServers).length) throw new Error();
  return definitions.parse(
    Object.entries(mcpServers).map(([name, server]) => {
      if (!Object.hasOwn(grants, name)) throw new Error();
      return {
        name,
        url: server.url,
        tokenEnv: server.headers?.Authorization.slice(9, -1),
        ...grants[name],
      };
    }),
  );
}

class ProbeError extends Error {
  constructor(
    name: string,
    readonly failure: McpFailure,
  ) {
    super(`MCP server unavailable or incompatible: ${name}`);
  }
}
export async function probeMcp(binding: McpBinding): Promise<McpProbe> {
  try {
    const mcp = await openMcp([binding], AbortSignal.timeout(16000));
    await mcp.close();
    return { connected: true, definitionBytes: mcp.definitionBytes, inputs: mcp.inputs };
  } catch (error) {
    return { connected: false, failure: error instanceof ProbeError ? error.failure : "transport" };
  }
}

type Profile = z.infer<typeof mcpProfile>;
type Permit = { name: string; input: unknown };
type Connection = {
  inputs: NonNullable<McpProbe["inputs"]>;
  fields: Map<string, Set<string>>;
  definitionBytes: number;
  server: McpSdkServerConfigWithInstance;
  close: () => Promise<void>;
};
export type McpBinding = {
  profile: Profile;
  connect: (
    signal: AbortSignal,
    discovery: AbortSignal,
    permits: Map<string, Permit>,
  ) => Promise<Connection>;
};

export function mcpDefinitions(env: NodeJS.ProcessEnv): Map<string, McpBinding> {
  const raw = env.NAVI_MCP_SERVERS?.trim();
  const result = new Map<string, McpBinding>();
  if (!raw && !env.NAVI_MCP_POLICY?.trim()) return result;
  try {
    const seen = new Set<string>();
    for (const config of parseServers(raw ?? "", env.NAVI_MCP_POLICY?.trim())) {
      const { name, tokenEnv, tools } = config;
      const guarded = config.requireApproval?.sort();
      if (
        guarded &&
        (guarded.some((t) => !tools.includes(t)) || new Set(guarded).size !== guarded.length)
      )
        throw new Error();
      const policy = {
        ...(guarded && { requireApproval: guarded }),
        ...(config.toolSearch && { toolSearch: config.toolSearch }),
      };
      const url = new URL(config.url);
      const local =
        url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
      if (
        (url.protocol !== "https:" && !local) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        seen.has(name) ||
        tools.length !== new Set(tools).size
      )
        throw new Error();
      seen.add(name);
      if (!config.enabled) continue;
      const token = tokenEnv ? env[tokenEnv] : undefined;
      if (tokenEnv && (!token || !/^[!-~]{1,4096}$/.test(token))) throw new Error();
      tools.sort();
      const version = createHash("sha256")
        .update(
          JSON.stringify([
            "mcp-http-v1",
            name,
            url.href,
            tools,
            tokenEnv,
            ...(Object.keys(policy).length ? [policy] : []),
          ]),
        )
        .digest("hex");
      const profile = { name, tools, version, ...policy };
      // Keep the endpoint and bearer credential outside serializable provider and model metadata.
      result.set(name, {
        profile,
        connect: (signal, discovery, permits) =>
          connect(profile, url, token, signal, discovery, permits),
      });
    }
    return result;
  } catch {
    throw new Error("Invalid NAVI_MCP_SERVERS configuration");
  }
}

// Accept only constraints that can be preserved by the Claude SDK's raw Zod shape.
const annotations = {
  title: z.string().max(256).optional(),
  description: z.string().max(2048).optional(),
};
const primitive = z.union([
  z.strictObject({
    ...annotations,
    type: z.literal("string"),
    minLength: z.int().nonnegative().optional(),
    maxLength: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    ...annotations,
    type: z.literal("string"),
    enum: z.array(z.string()).min(1).max(100),
  }),
  z.strictObject({
    ...annotations,
    type: z.enum(["integer", "number"]),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
  }),
  z.strictObject({ ...annotations, type: z.literal("boolean") }),
]);
const field = z.union([
  primitive,
  z.strictObject({
    ...annotations,
    type: z.literal("array"),
    items: primitive,
    minItems: z.int().nonnegative().optional(),
    maxItems: z.int().nonnegative().optional(),
  }),
]);
const schema = z.strictObject({
  ...annotations,
  $schema: z
    .enum([
      "https://json-schema.org/draft/2020-12/schema",
      "http://json-schema.org/draft-07/schema#",
    ])
    .optional(),
  type: z.literal("object"),
  properties: z.record(identifier, field).default({}),
  required: z.array(identifier).optional(),
  additionalProperties: z.literal(false).optional(),
});
function shapeFor(input: Tool["inputSchema"]) {
  const definition = schema.parse(input);
  if (
    Object.keys(definition.properties).length > 64 ||
    definition.required?.some((key) => !Object.hasOwn(definition.properties, key))
  )
    throw new Error();
  const converted = z.fromJSONSchema(definition);
  if (!(converted instanceof z.ZodObject)) throw new Error();
  return converted.shape;
}

function reply(text: string, isError = false) {
  const value = text.length > 8192 ? `${text.slice(0, 8176)}\n[truncated]` : text;
  return { isError, content: [{ type: "text" as const, text: value }] };
}

function bridge(
  client: Client,
  remote: Tool,
  token: string | undefined,
  signal: AbortSignal,
  guard?: { name: string; permits: Map<string, Permit> },
) {
  if (
    remote.execution?.taskSupport === "required" ||
    (token && JSON.stringify(remote.inputSchema).includes(token))
  )
    throw new Error();
  const clean = (text: string) => (token ? text.replaceAll(token, "[redacted]") : text);
  return tool(
    remote.name,
    clean(remote.description ?? remote.name).slice(0, 2048),
    shapeFor(remote.inputSchema),
    async (args, extra) => {
      const cancelled =
        extra &&
        typeof extra === "object" &&
        "signal" in extra &&
        extra.signal instanceof AbortSignal
          ? extra.signal
          : undefined;
      const callSignal = cancelled ? AbortSignal.any([signal, cancelled]) : signal;
      try {
        callSignal.throwIfAborted();
        if (guard) {
          const id = z
            .object({ _meta: z.object({ "claudecode/toolUseId": z.string() }) })
            .safeParse(extra).data?._meta["claudecode/toolUseId"];
          const permit = id ? guard.permits.get(id) : undefined;
          if (id) guard.permits.delete(id);
          if (permit?.name !== guard.name || !isDeepStrictEqual(permit.input, args))
            return reply("Approval required. Do not retry.", true);
        }
        const result = await client.request(
          { method: "tools/call", params: { name: remote.name, arguments: args } },
          CallToolResultSchema,
          {
            signal: callSignal,
            timeout: 60000,
          },
        );
        const text = result.content
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n");
        return text
          ? reply(clean(text), result.isError)
          : reply("MCP tool returned no text.", true);
      } catch {
        return reply(
          callSignal.aborted
            ? "MCP call cancelled."
            : "MCP call failed or timed out. Outcome unknown. Do not replay.",
          true,
        );
      }
    },
  );
}

// Bound decoded bytes before the SDK materializes JSON or SSE messages.
function limited(response: Response) {
  if (!response.body) return response;
  let bytes = 0;
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > 1024 * 1024) throw new Error("MCP response too large");
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(stream, { status: response.status, headers: response.headers });
}

async function connect(
  profile: Profile,
  url: URL,
  token: string | undefined,
  signal: AbortSignal,
  discovery: AbortSignal,
  permits: Map<string, Permit>,
): Promise<Connection> {
  const client = new Client(
    { name: "navi-plane", version: "1" },
    { enforceStrictCapabilities: true },
  );
  let ready = false;
  let stage: McpFailure = "handshake";
  let failure: McpFailure | undefined;
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { redirect: "error" },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
    async fetch(target, init) {
      if (String(target) !== url.href) throw new Error("Unexpected MCP destination");
      const headers = new Headers(init?.headers);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const signals = init?.signal ? [init.signal] : [];
      if (init?.method === "DELETE") signals.push(AbortSignal.timeout(2000));
      else signals.push(ready ? signal : discovery, AbortSignal.timeout(60000));
      const response = await fetch(url, {
        ...init,
        headers,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any(signals),
      }).catch((error) => {
        if (init?.method === "POST") failure = "transport";
        throw error;
      });
      if (!ready && init?.method === "POST" && !response.ok) {
        if (response.status === 401 || response.status === 403) failure = "auth";
        if (response.status === 404 || response.status === 405) failure = "endpoint";
      }
      return limited(response);
    },
  });
  const close = async () => {
    if (transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  };
  try {
    await client.connect(transport, { signal: discovery });
    stage = "discovery";
    const found = new Map<string, Tool>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      // Do not compile output validators from tools outside the allowlist.
      const page = await client.request(
        { method: "tools/list", params: { cursor } },
        ListToolsResultSchema,
        { signal: discovery },
      );
      for (const item of page.tools) {
        if (!profile.tools.includes(item.name)) continue;
        if (found.has(item.name)) throw new Error();
        found.set(item.name, item);
      }
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (!cursor || seen.has(cursor) || seen.size >= 15) throw new Error();
        seen.add(cursor);
      }
    } while (cursor !== undefined);
    const tools = profile.tools.map((name) => {
      const remote = found.get(name);
      if (!remote) throw new ProbeError(profile.name, "missing");
      stage = "schema";
      return bridge(
        client,
        remote,
        token,
        signal,
        profile.requireApproval?.includes(name)
          ? { name: `mcp__${profile.name}__${name}`, permits }
          : undefined,
      );
    });
    discovery.throwIfAborted();
    const server = createSdkMcpServer({ name: profile.name, tools });
    ready = true;
    const fields = new Map<string, Set<string>>();
    const definitions = Array.from(found.values(), ({ name, description, inputSchema }) => {
      fields.set(
        `mcp__${profile.name}__${name}`,
        new Set(Object.keys(inputSchema.properties ?? {})),
      );
      return { name, description, inputSchema };
    });
    return {
      server,
      close,
      fields,
      inputs: definitions.map(({ name, inputSchema }) => ({
        name,
        parameters: Object.keys(inputSchema.properties ?? {}).map((key) => ({
          name: key,
          required: inputSchema.required?.includes(key) ?? false,
        })),
      })),
      definitionBytes: Buffer.byteLength(JSON.stringify(definitions)),
    };
  } catch (error) {
    const reason = discovery.aborted
      ? "timeout"
      : (failure ?? (error instanceof ProbeError ? error.failure : stage));
    await close();
    throw new ProbeError(profile.name, reason);
  }
}

export async function openMcp(bindings: McpBinding[], signal: AbortSignal) {
  const servers: Record<string, McpSdkServerConfigWithInstance> = {};
  const permits = new Map<string, Permit>();
  const guarded = new Set(
    bindings.flatMap(
      ({ profile: p }) => p.requireApproval?.map((t) => `mcp__${p.name}__${t}`) ?? [],
    ),
  );
  const search = bindings.some((b) => b.profile.toolSearch);
  const names: string[] = [];
  const connections: Connection[] = [];
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const discovery = AbortSignal.any([active, AbortSignal.timeout(15000)]);
  async function close() {
    lifetime.abort();
    await Promise.all(connections.splice(0).map((connection) => connection.close()));
  }
  try {
    for (const { profile, connect } of bindings) {
      active.throwIfAborted();
      if (Object.hasOwn(servers, profile.name)) throw new Error("Duplicate MCP server");
      const connection = await connect(active, discovery, permits);
      connections.push(connection);
      active.throwIfAborted();
      servers[profile.name] = connection.server;
      names.push(...profile.tools.map((name) => `mcp__${profile.name}__${name}`));
    }
    return {
      servers,
      inputs: connections.flatMap((c) => c.inputs),
      definitionBytes: connections.reduce((sum, c) => sum + c.definitionBytes, 0),
      knownFields: (name: string, keys: string[]) =>
        connections.some((c) => {
          const valid = c.fields.get(name);
          return valid && keys.every((key) => valid.has(key));
        }),
      names,
      close,
      guarded,
      search,
      grant: (id: string, permit: Permit) => permits.set(id, permit),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
