import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import {
  parseProvider,
  describe as targetFor,
} from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { initTracing } from "../../apps/agent-server/src/observability/tracing.ts";
import { messagesFixture } from "../fixtures/messages.ts";
import { type Governance, gateway, listen, type Mode } from "./agentgateway.ts";

function charges(directory: string) {
  const db = new DatabaseSync(join(directory, "budget.db"), { readOnly: true });
  try {
    return db
      .prepare(
        "select used_amount from budget_usage where unit='Tokens' and used_amount>0 order by used_amount",
      )
      .all()
      .map((row) => row.used_amount);
  } finally {
    db.close();
  }
}

async function experiment(
  { mode, ...options }: Pick<Governance, "tokens" | "requests"> & { mode: Mode },
  {
    beforeReply,
    disconnect,
    cached,
  }: {
    beforeReply?: (index: number) => Promise<void>;
    disconnect?: boolean;
    cached?: boolean;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "navi-budget-"));
  const clients: [string, string] = [randomUUID(), randomUUID()];
  const { server, requests } = messagesFixture(
    async (index) => {
      if (disconnect && index === 1) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        server.closeAllConnections();
      }
      await beforeReply?.(index);
    },
    cached ? { cache_read_input_tokens: 5, cache_creation_input_tokens: 2 } : undefined,
  );
  const upstreamKeys: unknown[] = [];
  server.prependListener("request", (req) => {
    upstreamKeys.push(req.headers["x-api-key"]);
    req.url = req.url?.replace(/^\/anthropic/, "");
  });
  const upstream = new URL(`http://127.0.0.1:${await listen(server)}/anthropic`);
  const start = () => gateway(upstream, "fixture-only", mode, { ...options, directory, clients });
  let proxy: Awaited<ReturnType<typeof gateway>> | undefined;
  async function close() {
    await proxy?.close();
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await rm(directory, { recursive: true, force: true });
  }
  try {
    proxy = await start();
  } catch (error) {
    await close();
    throw error;
  }
  return {
    directory,
    requests,
    upstreamKeys,
    clients,
    get baseURL() {
      if (!proxy) throw new Error("Gateway stopped");
      return proxy.baseURL;
    },
    async restart() {
      await proxy?.close();
      proxy = await start();
    },
    async stop() {
      await proxy?.close();
      proxy = undefined;
    },
    close,
    async send(key?: string) {
      if (!proxy) throw new Error("Gateway stopped");
      const r = await fetch(`${proxy.baseURL}/v1/messages?beta=true`, {
        method: "POST",
        headers: {
          ...(key && { "x-api-key": key }),
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
          "x-user-id": "bob",
        },
        body: JSON.stringify({
          model: "deepseek-flash",
          stream: true,
          max_tokens: 100,
          messages: [{ role: "user", content: "hello" }],
        }),
        signal: AbortSignal.timeout(5000),
      });
      const text = await r.text();
      for (const secret of [...clients, "fixture-only"]) expect(text.includes(secret)).toBe(false);
      if (r.ok) expect(text).toContain("message_stop");
      return r.status;
    },
  };
}

it.each(["detect", "passthrough"] as const)(
  "measures native token enforcement in %s mode",
  async (mode) => {
    const lab = await experiment({ mode, tokens: 10 });
    try {
      const [alice, bob] = lab.clients;
      expect(await lab.send()).toBe(401);
      expect(await lab.send("unknown")).toBe(401);
      expect(await lab.send(alice)).toBe(200);
      const next = mode === "detect" ? 429 : 200;
      expect(await lab.send(alice)).toBe(next);
      expect(await lab.send(bob)).toBe(200);
      await lab.restart();
      expect(await lab.send(alice)).toBe(next);
      expect(lab.upstreamKeys).toEqual(Array(mode === "detect" ? 2 : 4).fill("fixture-only"));
      await lab.stop();
      expect(charges(lab.directory)).toEqual(mode === "detect" ? [12, 12] : []);
    } finally {
      await lab.close();
    }
  },
);

it("isolates concurrent request buckets by authenticated identity", async () => {
  const lab = await experiment({ mode: "detect", tokens: 1000, requests: 2 });
  try {
    const [alice, bob] = lab.clients;
    const statuses = await Promise.all([alice, alice, alice, alice, bob].map(lab.send));
    expect(statuses.slice(0, 4).sort()).toEqual([200, 200, 429, 429]);
    expect(statuses[4]).toBe(200);
    expect(lab.requests).toHaveLength(3);
  } finally {
    await lab.close();
  }
});

it("records overshoot when two responses settle after admission", async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lab = await experiment(
    { mode: "detect", tokens: 10 },
    {
      beforeReply: async (index) => {
        if (index === 1) release();
        await barrier;
      },
    },
  );
  try {
    const [alice] = lab.clients;
    expect(await Promise.all([lab.send(alice), lab.send(alice)])).toEqual([200, 200]);
    expect(await lab.send(alice)).toBe(429);
    await lab.stop();
    expect(charges(lab.directory)).toEqual([24]);
  } finally {
    release();
    await lab.close();
  }
}, 10000);

type Span = { name: string; attributes: { key: string; value: { stringValue?: string } }[] };
type Export = { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] };

function generations(payloads: string[]) {
  return payloads
    .flatMap((payload) => (JSON.parse(payload) as Export).resourceSpans)
    .flatMap((resource) => resource.scopeSpans)
    .flatMap((scope) => scope.spans)
    .filter((span) => span.name === "claude-agent-sdk")
    .map((span) => new Map(span.attributes.map((a) => [a.key, a.value.stringValue])));
}

it.each(["normal", "disconnect", "cached"])(
  "reconciles SDK, gateway and Langfuse export by run (%s)",
  async (scenario) => {
    const disconnect = scenario === "disconnect";
    const cached = scenario === "cached";
    const lab = await experiment({ mode: "detect", tokens: 1000 }, { disconnect, cached });
    const payloads: string[] = [];
    const collector = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      payloads.push(
        (req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString(),
      );
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    const controller = new AbortController();
    try {
      vi.stubEnv("NAVI_DATA_DIR", lab.directory);
      vi.stubEnv("LANGFUSE_BASE_URL", `http://127.0.0.1:${await listen(collector)}`);
      vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-fixture");
      vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-fixture");
      vi.stubEnv("LANGFUSE_CAPTURE_CONTENT", "false");
      const tracing = initTracing();
      const provider = parseProvider({
        MODEL_BASE_URL: lab.baseURL,
        MODEL_API_KEY: lab.clients[0],
        MODEL_NAME: "deepseek-flash",
      });
      if (!provider || !tracing) throw new Error("Missing test provider");
      const input = {
        target: targetFor(provider),
        sessionId: randomUUID(),
        runId: randomUUID(),
        text: "file-request",
        workspaceVersion: null,
        harnessState: null,
      };
      const run = tracing.start(input);
      let usage: unknown;
      try {
        for await (const event of claude(input, controller, provider, [], run)) {
          run?.record(event);
          if (event.type === "done") usage = event.usage;
        }
      } finally {
        run?.end(controller.signal.aborted);
        await tracing.shutdown();
      }
      await lab.stop();
      const spans = generations(payloads);
      const total: number[] = [];
      for (const attrs of spans) {
        expect(attrs.get("session.id")).toBe(input.sessionId);
        expect(attrs.get("langfuse.observation.metadata.runId")).toBe(JSON.stringify(input.runId));
        const details = attrs.get("langfuse.observation.usage_details");
        if (details) total.push(JSON.parse(details).total);
        else expect(attrs.get("langfuse.observation.status_message")).toBe("incomplete");
      }
      expect(spans).toHaveLength(disconnect ? 3 : 2);
      expect(lab.requests).toHaveLength(spans.length);
      expect(total.sort((a, b) => a - b)).toEqual(cached ? [19, 25] : [12, 18]);
      expect(usage).toMatchObject({
        input: disconnect ? 30 : 20,
        output: 10,
        read: cached ? 10 : 0,
        write: cached ? 4 : 0,
      });
      expect(charges(lab.directory)).toEqual([cached ? 44 : 30]);
      for (const secret of [...lab.clients, "fixture-only", "sk-lf-fixture", "file-request"])
        expect(payloads.join("").includes(secret)).toBe(false);
    } finally {
      controller.abort();
      collector.closeAllConnections();
      await collector[Symbol.asyncDispose]();
      vi.unstubAllEnvs();
      await lab.close();
    }
  },
  30000,
);
