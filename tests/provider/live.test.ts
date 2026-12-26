import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  parseProvider,
  describe as targetFor,
} from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import type { Publication } from "../../packages/protocol/src/internal.ts";
import { gateway } from "../gateway/agentgateway.ts";

it.skipIf(process.env.NAVI_LIVE_PROVIDER !== "1")(
  "streams, resumes and saves a synthetic file",
  async () => {
    const direct = parseProvider(process.env);
    if (!direct?.baseURL.startsWith("https://"))
      throw new Error("Set MODEL_API_KEY, MODEL_NAME and an HTTPS MODEL_BASE_URL");
    const root = await mkdtemp(join(tmpdir(), "navi-provider-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    const marker = randomUUID();
    const sessionId = randomUUID();
    const controller = new AbortController();
    let proxy: Awaited<ReturnType<typeof gateway>> | undefined;
    try {
      const mode = process.env.NAVI_LIVE_GATEWAY;
      if (mode && !["0", "1", "detect"].includes(mode))
        throw new Error("Unknown NAVI_LIVE_GATEWAY mode");
      if (mode === "1" || mode === "detect") {
        proxy = await gateway(
          new URL(direct.baseURL),
          direct.key,
          mode === "1" ? "passthrough" : "detect",
        );
      }
      const provider = proxy ? { ...direct, baseURL: proxy.baseURL, key: proxy.key } : direct;
      const target = targetFor(provider);
      let prior: Publication | undefined;
      for (const text of [
        `Remember the exact code ${marker}. Repeat it and explain the water cycle in 100 words. Do not use tools.`,
        "Use save_file to save the exact code from my previous message as code.txt with no other text. Then confirm.",
      ]) {
        const input = {
          sessionId,
          target,
          text,
          ...(prior ?? { workspaceVersion: null, harnessState: null }),
        };
        let deltas = 0;
        let answer = "";
        let saved = false;
        let resumed = false;
        let result: Publication | undefined;
        for await (const event of claude(input, controller, provider)) {
          if (event.type === "context") resumed = event.context.source === "sdk";
          if (event.type === "delta") {
            deltas++;
            answer += event.text;
          }
          if (
            event.type === "step" &&
            event.step.tool === "save" &&
            event.step.status === "success"
          )
            saved = true;
          if (event.type === "done") {
            result = event.publication ?? undefined;
            if (prior)
              expect(
                event.artifacts?.some((f) => f.name === "code.txt" && f.content.trim() === marker),
              ).toBe(true);
          }
        }
        expect(!!result?.harnessState).toBe(true);
        if (prior) {
          expect(resumed && saved).toBe(true);
        } else {
          expect(deltas).toBeGreaterThan(1);
          expect(answer.includes(marker)).toBe(true);
        }
        prior = result;
      }
    } finally {
      controller.abort();
      await proxy?.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  600000,
);
