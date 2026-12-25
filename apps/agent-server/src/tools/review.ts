import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { RecoveryHistory } from "@navi/protocol/internal";
import { z } from "zod";

export const reviewName = "mcp__history__review_run";

export function reviewTurn(history: RecoveryHistory, turn?: number) {
  const selected = turn ?? history.total;
  const row = history.turns.find((t) => t.turn === selected);
  if (!row)
    return {
      unavailable: true,
      requestedTurn: selected,
      availableTurns: history.turns.map((t) => t.turn),
    };
  return {
    turn: row.turn,
    status: row.status,
    failure: row.failure ?? null,
    ...(row.plan?.length && { plan: row.plan }),
    steps: row.executionSteps ?? null,
    publishedFiles: row.publishedFiles ?? null,
    durationMs: row.durationMs ?? null,
    explanation:
      row.failure === "turn_limit"
        ? "SDK model turn budget exhausted. This is not a wall-clock timeout."
        : undefined,
  };
}

export function reviewServer(history: RecoveryHistory) {
  return createSdkMcpServer({
    name: "history",
    tools: [
      tool(
        "review_run",
        "Read a prior turn's recorded status, failure code, last reported plan, tool outcomes and published file count in this session. Defaults to the previous turn. A successful save step only stages a file. Never infer unrecorded causes.",
        { turn: z.number().int().positive().optional() },
        async ({ turn }) => ({
          content: [{ type: "text", text: JSON.stringify(reviewTurn(history, turn)) }],
        }),
      ),
    ],
  });
}
