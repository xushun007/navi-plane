import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { agentEvent } from "../../packages/protocol/src/internal.ts";
import { listen } from "./agentgateway.ts";

it.each([
  [401, "authentication_error", "model_auth"],
  [402, "billing_error", "model_billing"],
  [429, "rate_limit_error", "model_rate_limit"],
  [503, "api_error", "model_unavailable"],
] as const)(
  "classifies terminal HTTP %i without forwarding provider text",
  async (status, type, modelFailure) => {
    const root = await mkdtemp(join(tmpdir(), "navi-rejection-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    let requests = 0;
    const server = createServer((req, res) => {
      req.resume();
      requests++;
      res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
      res.end(
        JSON.stringify({ type: "error", error: { type, message: "private-upstream-marker" } }),
      );
    });
    const controller = new AbortController();
    try {
      const registry = loadRegistry({
        MODEL_NAME: "deepseek-flash",
        MODEL_API_KEY: "fixture-only",
        MODEL_BASE_URL: `http://127.0.0.1:${await listen(server)}`,
        NAVI_DEFAULT_SANDBOX: "false",
      });
      const target = registry.capabilities.target;
      const provider = target && registry.resolve(target);
      if (!target || !provider) throw Error("Missing fixture provider");
      const events = [];
      for await (const event of claude(
        {
          target,
          runId: randomUUID(),
          sessionId: randomUUID(),
          text: "test",
          workspaceVersion: null,
          harnessState: null,
        },
        controller,
        provider,
      )) {
        events.push(agentEvent.parse(event));
      }
      expect(JSON.stringify(events)).not.toContain("private-upstream-marker");
      expect(events.filter((e) => ["delta", "error", "done", "step"].includes(e.type))).toEqual([
        { type: "error", reason: "model", modelFailure },
      ]);
      expect(requests).toBe(1);
    } finally {
      controller.abort();
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);
