import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import {
  type Provider,
  describe as targetFor,
} from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import type { Publication } from "../../packages/protocol/src/internal.ts";
export async function verifyProvider(provider: Provider, turns: 2 | 21) {
  const root = await mkdtemp(join(tmpdir(), "navi-provider-"));
  vi.stubEnv("NAVI_DATA_DIR", root);
  const marker = randomUUID();
  const sessionId = randomUUID();
  const controller = new AbortController();
  try {
    const target = targetFor(provider);
    let prior: Publication | undefined;
    const prompts = [
      `Remember the exact code ${marker}. Repeat it and explain the water cycle in 100 words. Do not use tools.`,
      ...Array.from(
        { length: turns - 2 },
        (_, i) => `Reply only ROUND_${i + 2}. Do not use tools.`,
      ),
      "Use save_file to save the exact code from my first message as code.txt with no other text. Then confirm.",
    ];
    for (const [index, text] of prompts.entries()) {
      const last = index === prompts.length - 1;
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
        if (event.type === "step" && event.step.tool === "save" && event.step.status === "success")
          saved = true;
        if (event.type === "done") {
          result = event.publication ?? undefined;
          if (last)
            expect(
              event.artifacts?.some((f) => f.name === "code.txt" && f.content.trim() === marker),
            ).toBe(true);
        }
      }
      expect(!!result?.harnessState).toBe(true);
      if (prior) expect(resumed).toBe(true);
      if (last) expect(saved).toBe(true);
      else if (prior) {
        expect(saved).toBe(false);
        expect(answer.trim()).toBe(`ROUND_${index + 1}`);
      } else {
        expect(deltas).toBeGreaterThan(1);
        expect(answer.includes(marker)).toBe(true);
      }
      prior = result;
    }
  } finally {
    controller.abort();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}
