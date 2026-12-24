import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolveContext } from "../../apps/agent-server/src/context.ts";
import { execution } from "../../packages/protocol/src/index.ts";

const input = execution.parse({
  sessionId: randomUUID(),
  resume: randomUUID(),
  target: { ref: "c".repeat(64), model: "example" },
  text: "继续",
  history: {
    total: 3,
    gaps: 2,
    turns: [
      {
        turn: 1,
        status: "INTERRUPTED",
        text: "original-123",
        answer: null,
        gap: true,
        truncated: false,
      },
      {
        turn: 2,
        status: "SUCCEEDED",
        text: "second-456",
        answer: "response-789",
        gap: false,
        truncated: true,
      },
      {
        turn: 3,
        status: "CANCELLED",
        text: "cancelled-123",
        answer: null,
        gap: true,
        truncated: false,
      },
    ],
  },
});
it("supplements a valid SDK session with only missing user messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-context-"));
  try {
    const project = join(dir, "projects", "private");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, `${input.resume}.jsonl`), "{}\n");
    const outcome = await resolveContext(input, dir);
    expect(outcome.resume).toBe(input.resume);
    expect(outcome.stats).toMatchObject({
      source: "sdk+postgres",
      recoveredTurns: 2,
      priorTurns: 3,
      omittedTurns: 0,
    });
    expect(outcome.prompt).toMatch(/INTERRUPTED.*original-123.*CANCELLED.*cancelled-123/s);
    expect(outcome.prompt).not.toMatch(/second-456|response-789/);
    expect(outcome.prompt.endsWith("继续")).toBe(true);
    const native = await resolveContext(
      { ...input, history: { turns: [], total: 3, gaps: 0 } },
      dir,
    );
    expect(native.prompt).toBe("继续");
    expect(native.stats.source).toBe("sdk");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("recovers the bounded database window before calling the SDK when a transcript is absent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-context-"));
  try {
    const result = await resolveContext(input, dir);
    expect(result.resume).toBeNull();
    expect(result.prompt).toMatch(/original-123.*second-456.*response-789.*cancelled-123/s);
    expect(result.stats).toMatchObject({
      source: "postgres",
      transcriptMissing: true,
      truncatedAnswers: 1,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
