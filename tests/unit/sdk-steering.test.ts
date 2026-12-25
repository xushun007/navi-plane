import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import type { AgentEvent } from "../../packages/protocol/src/internal.ts";
import type { SteerInput } from "../../packages/protocol/src/public.ts";
import { messagesFixture } from "../fixtures/messages.ts";

function latch() {
  let resolve = () => {};
  const ready = new Promise<void>((done) => {
    resolve = done;
  });
  return { ready, resolve };
}

for (const mode of ["tool", "late", "silent", "cancel"] as const) {
  it(`delivers only consumed instructions to the installed SDK (${mode})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "navi-steering-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    const release = latch();
    const sent = latch();
    const shutdown = latch();
    const controller = new AbortController();
    const item = { id: crypto.randomUUID(), text: "/help @private.md steer-marker" };
    async function* inbox(): AsyncGenerator<SteerInput> {
      await release.ready;
      yield item;
      yield item;
      sent.resolve();
      await shutdown.ready;
    }
    const { server, requests } = messagesFixture(async (index) => {
      if (index === 0 && (mode === "late" || mode === "cancel")) {
        release.resolve();
        await sent.ready;
        if (mode === "cancel") controller.abort();
      }
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("missing local server");
      const model = "deepseek-flash";
      const events: AgentEvent[] = [];
      const stream = claude(
        {
          sessionId: crypto.randomUUID(),
          text: mode === "tool" ? "bash-file-request" : "ordinary",
          workspaceVersion: null,
          harnessState: null,
          target: { model, ref: "a".repeat(64) },
        },
        controller,
        { model, key: "fixture-only", sandbox: true, baseURL: `http://127.0.0.1:${address.port}` },
        [{ name: "test.txt", text: "initial-attachment" }],
        undefined,
        inbox(),
      );
      async function consume() {
        for await (const event of stream) {
          if (
            event.type === "step" &&
            event.step.tool === "bash" &&
            event.step.phase === "executing"
          )
            release.resolve();
          events.push(event);
        }
      }
      if (mode === "cancel") {
        await expect(consume()).rejects.toThrow();
        expect(events.some((e) => e.type === "done" || e.type === "steering")).toBe(false);
        expect(requests).toHaveLength(1);
        return;
      }
      await consume();
      const applied = events.filter((e) => e.type === "steering");
      expect(events.at(-1)?.type).toBe("done");
      expect(requests[0]).toContain("initial-attachment");
      expect(requests[0]).not.toContain("steer-marker");
      expect(requests.join("")).not.toContain(item.id);
      if (mode === "tool") {
        expect(requests).toHaveLength(3);
        expect(requests[1].split(item.text)).toHaveLength(2);
        expect(applied).toEqual([{ type: "steering", status: "applied", id: item.id }]);
        const secondTool = events.findIndex(
          (event) => event.type === "step" && event.step.tool === "save",
        );
        expect(secondTool).toBeGreaterThan(events.indexOf(applied[0]));
      } else {
        expect(requests).toHaveLength(1);
        expect(applied).toEqual([]);
      }
      expect(events.at(-1)).toMatchObject({
        publication: {
          workspaceVersion: expect.any(String),
          harnessState: mode === "late" ? null : { format: "claude-v1" },
        },
      });
    } finally {
      release.resolve();
      sent.resolve();
      shutdown.resolve();
      server.closeAllConnections();
      server.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
}
