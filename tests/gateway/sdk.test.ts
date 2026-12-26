import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { exampleServer } from "../../apps/agent-server/src/examples/mcp.ts";
import { decide } from "../../apps/agent-server/src/execution/approvals.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { messagesFixture } from "../fixtures/messages.ts";
import { gateway, listen } from "./agentgateway.ts";

it.each(["approve", "deny", "stop", "direct-stop", "disconnect", "direct-disconnect"])(
  "preserves SDK tool discovery and approval (%s)",
  async (choice) => {
    const stop = choice.endsWith("stop");
    const disconnect = choice.endsWith("disconnect");
    const approved = choice === "approve" || disconnect;
    const root = await mkdtemp(join(tmpdir(), "navi-gateway-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    const { server, requests } = messagesFixture(async (index) => {
      if (disconnect && index === 2) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        server.closeAllConnections();
      }
    });
    const mcp = exampleServer();
    const network = vi.spyOn(globalThis, "fetch");
    const paths: string[] = [];
    server.prependListener("request", (req) => {
      paths.push(req.url ?? "");
      req.url = req.url?.replace(/^\/anthropic/, "");
    });
    const controller = new AbortController();
    let proxy: Awaited<ReturnType<typeof gateway>> | undefined;
    try {
      const baseURL = `http://127.0.0.1:${await listen(server)}/anthropic`;
      if (!choice.startsWith("direct-")) proxy = await gateway(new URL(baseURL), "fixture-only");
      const url = `http://127.0.0.1:${await listen(mcp)}/mcp`;
      const registry = loadRegistry({
        MODEL_NAME: "deepseek-flash",
        MODEL_API_KEY: proxy?.key ?? "fixture-only",
        MODEL_BASE_URL: proxy?.baseURL ?? baseURL,
        NAVI_DEFAULT_SANDBOX: "false",
        NAVI_DEFAULT_CAPABILITIES: JSON.stringify({ mcp: ["sample"] }),
        NAVI_MCP_SERVERS: JSON.stringify([
          { name: "sample", url, tools: ["lookup"], requireApproval: ["lookup"], toolSearch: true },
        ]),
      });
      const target = registry.capabilities.target;
      const provider = target && registry.resolve(target);
      if (!target || !provider) throw new Error("Missing test model");
      const runId = randomUUID();
      const input = {
        target,
        runId,
        sessionId: randomUUID(),
        text: "discovery-regression",
        workspaceVersion: null,
        harnessState: null,
      };
      const deltas: string[] = [];
      const approvals = new Set<string>();
      let usage: unknown;
      try {
        for await (const event of claude(input, controller, provider)) {
          if (event.type === "step" && event.step.approval?.status === "pending") {
            approvals.add(event.step.id);
            if (stop) controller.abort();
            else expect(decide(runId, event.step.id, approved)).toBe(true);
          }
          if (event.type === "delta") deltas.push(event.text);
          if (event.type === "done") usage = event.usage;
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
      expect(approvals.size).toBe(1);
      const calls = network.mock.calls.filter(
        ([address, init]) =>
          String(address) === url &&
          typeof init?.body === "string" &&
          JSON.parse(init.body).method === "tools/call",
      );
      expect(calls).toHaveLength(approved ? 1 : 0);
      expect(paths).toHaveLength(requests.length);
      if (disconnect) {
        // The SDK retries the model request after message_start, with the same tool result.
        expect(requests).toHaveLength(4);
        expect(JSON.parse(requests[3]).messages).toEqual(JSON.parse(requests[2]).messages);
      } else {
        expect(paths.length).toBeGreaterThanOrEqual(stop ? 2 : 3);
        expect(paths.length).toBeLessThanOrEqual(3);
        expect(new Set(requests).size).toBe(paths.length);
      }
      if (requests[2]) expect(requests[2]).toContain("toolu_query");
      if (stop && requests[2]) {
        expect(JSON.parse(requests[2]).messages.at(-1)).toMatchObject({
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_query",
              is_error: true,
              content: expect.stringContaining("AbortError"),
            },
          ],
        });
      }
      for (const path of paths) expect(path).toMatch(/^\/anthropic\/v1\/messages(\?|$)/);
      expect(requests.join("").includes("coordinates agents")).toBe(approved);
      if (!stop) {
        expect(deltas).toEqual(["hello", " world"]);
        expect(usage).toMatchObject({ input: disconnect ? 40 : 30, output: 18 });
      } else expect(usage).toBeUndefined();
    } finally {
      controller.abort();
      await proxy?.close();
      server.closeAllConnections();
      mcp.closeAllConnections();
      await Promise.all([server[Symbol.asyncDispose](), mcp[Symbol.asyncDispose]()]);
      network.mockRestore();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);
