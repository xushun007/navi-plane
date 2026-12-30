import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  fitHistory,
  recoveryByteLimit,
  resolveContext,
} from "../../apps/agent-server/src/harness/claude/context.ts";
import { contextReport, execution } from "../../packages/protocol/src/index.ts";

const nativeId = randomUUID();
const input = execution.parse({
  sessionId: randomUUID(),
  workspaceVersion: randomUUID(),
  harnessState: { format: "claude-v1", ref: nativeId },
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
        plan: [{ title: "Check draft report", status: "in_progress" }],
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
    await writeFile(join(project, `${nativeId}.jsonl`), "{}\n");
    const outcome = await resolveContext(input, dir);
    expect(outcome.resume).toBe(nativeId);
    expect(outcome.stats).toMatchObject({
      source: "sdk+postgres",
      recoveredTurns: 2,
      priorTurns: 3,
      omittedTurns: 0,
    });
    expect(outcome.prompt).toMatch(/INTERRUPTED.*original-123.*CANCELLED.*cancelled-123/s);
    expect(outcome.prompt).not.toMatch(/second-456|response-789/);
    expect(outcome.prompt).toContain("Check draft report");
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
    expect(result.prompt).toContain("Check draft report");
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

it("prioritizes complete questions over answer excerpts under the recovery byte cap", () => {
  const history = Array.from({ length: 16 }, (_, i) => ({
    turn: i + 1,
    status: "SUCCEEDED" as const,
    text: "问".repeat(820),
    answer: "答".repeat(1500),
    gap: false,
    truncated: false,
  }));
  const { turns, truncatedAnswers } = fitHistory(history);
  expect(turns).toHaveLength(16);
  expect(truncatedAnswers).toBeGreaterThan(0);
  expect(turns.at(-1)?.assistant).toBe(history[15].answer);
  expect(Buffer.byteLength(JSON.stringify(turns))).toBeLessThanOrEqual(recoveryByteLimit);
  const oversized = fitHistory(history.map((t) => ({ ...t, text: `a${"\u0001".repeat(999)}` })));
  expect(oversized.turns.length).toBeLessThan(16);
  expect(oversized.turns[0].turn).toBe(1);
  expect(oversized.turns.at(-1)?.turn).toBe(16);
  expect(oversized.turns.every((t) => t.user.length === 1000)).toBe(true);
});
it("rejects private fields in public context reports", () => {
  const report = {
    source: "new",
    priorTurns: 0,
    missingTurns: 0,
    recoveredTurns: 0,
    omittedTurns: 0,
    truncatedAnswers: 0,
    transcriptMissing: false,
  };
  expect(contextReport.safeParse({ ...report, history: "never export" }).success).toBe(false);
  expect(
    contextReport.parse({ ...report, compaction: { trigger: "auto", before: 8192, after: 2048 } })
      .compaction?.after,
  ).toBe(2048);
});

it("keeps recent confirmed corrections in order and reports omissions without displacing the prompt", () => {
  const appliedSteering = Array.from({ length: 80 }, (_, index) => `${index} ${"字".repeat(800)}`);
  const { turns, omittedSteering } = fitHistory([
    {
      turn: 1,
      status: "CANCELLED",
      gap: true,
      text: "original",
      answer: null,
      truncated: false,
      appliedSteering,
    },
  ]);
  expect(omittedSteering).toBeGreaterThan(0);
  expect(turns[0].user).toBe("original");
  expect(turns[0].appliedSteering).toEqual(appliedSteering.slice(omittedSteering));
  expect(Buffer.byteLength(JSON.stringify(turns))).toBeLessThanOrEqual(recoveryByteLimit);
});

it("keeps the newest corrections across turns and includes the history envelope in 48 KiB", async () => {
  const correction = (n: number) => `update-${n}-${"改".repeat(975)}`;
  const turns = Array.from({ length: 16 }, (_, i) => ({
    turn: i === 0 ? 1 : 6 + i,
    status: "INTERRUPTED" as const,
    text: `turn-${i}-${"文".repeat(850)}`,
    answer: null,
    gap: true,
    truncated: false,
    appliedSteering: [correction(i)],
  }));
  const current = "当前消息".repeat(250);
  const draft = execution.parse({
    ...input,
    text: current,
    harnessState: null,
    history: { total: 21, gaps: 21, turns },
  });
  const result = await resolveContext(draft, "");
  const data = result.prompt.split("\n")[2];
  expect(Buffer.byteLength(data)).toBeLessThanOrEqual(recoveryByteLimit);
  expect(result.stats).toMatchObject({
    priorTurns: 21,
    recoveredTurns: 16,
    omittedTurns: 5,
    omittedSteering: 14,
  });
  expect(data).toContain('"omittedSteering":14');
  expect(data).toContain(correction(15));
  expect(data).toContain(correction(14));
  expect(data).not.toContain("update-0-");
  expect(result.prompt.endsWith(current)).toBe(true);
  const oversized = fitHistory(turns.map((t) => ({ ...t, text: "\u0001".repeat(998) })));
  expect(oversized.turns.length).toBeLessThan(16);
  expect(oversized.omittedSteering).toBe(
    16 - oversized.turns.flatMap((t) => t.appliedSteering ?? []).length,
  );
});

it("keeps both ends of replies at code point boundaries under byte pressure", () => {
  const history = Array.from({ length: 16 }, (_, i) => ({
    turn: i + 1,
    status: "SUCCEEDED" as const,
    text: "问".repeat(870),
    answer: "🚀".repeat(64) + "答".repeat(1320) + "🧭".repeat(64),
    gap: false,
    truncated: false,
  }));
  const { turns, truncatedAnswers } = fitHistory(history);
  expect(turns.at(-1)?.assistant).toBe(history[15].answer);
  expect(turns.at(-2)?.assistant).toBe(`${"🚀".repeat(64)}[…]${"🧭".repeat(64)}`);
  expect(truncatedAnswers).toBe(15);
  expect(
    Buffer.byteLength(
      JSON.stringify({ priorTurns: 16, omittedTurns: 0, omittedSteering: 0, turns }),
    ),
  ).toBeLessThanOrEqual(recoveryByteLimit);
});
