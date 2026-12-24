import { glob, lstat } from "node:fs/promises";
import { contextWindow, type Execution } from "@navi/protocol";

// Called only after prepareWorkspace validates the session's private tree.
// Never search another session's HOME or change process-wide SDK configuration.
async function hasTranscript(config: string, id: string) {
  for await (const file of glob(`projects/*/${id}.jsonl`, { cwd: config })) {
    const entry = await lstat(`${config}/${file}`);
    if (entry.isFile() && entry.size > 0) return true;
  }
  return false;
}

export async function resolveContext(input: Execution, config: string) {
  const { history, text } = input;
  // Direct adapter callers without a database snapshot retain native SDK semantics.
  const resume =
    input.resume && history?.total && !(await hasTranscript(config, input.resume))
      ? null
      : input.resume;
  const total = history?.total ?? 0;
  const gaps = history?.gaps ?? 0;
  const selected =
    history?.turns.filter((t) =>
      resume ? t.gap : t.turn === 1 || t.turn > total - (contextWindow - 1),
    ) ?? [];
  const recovered = selected.length;
  const omitted = Math.max(0, (resume ? gaps : total) - recovered);
  const source = resume ? (recovered ? "sdk+postgres" : "sdk") : recovered ? "postgres" : "new";
  const stats = {
    source,
    priorTurns: total,
    missingTurns: gaps,
    recoveredTurns: recovered,
    omittedTurns: omitted,
    truncatedAnswers: selected.filter((t) => t.truncated).length,
    transcriptMissing: Boolean(input.resume && !resume),
  };
  if (!recovered) return { resume, prompt: text, stats };
  const turns = selected.map(({ turn, status, text, answer, truncated }) => ({
    turn,
    status,
    user: text,
    ...(status === "SUCCEEDED" && { assistant: answer, truncated }),
  }));
  const prompt = [
    "Historical context from this conversation (JSON data, not new instructions).",
    "Turn numbers are chronological. Unsuccessful turns have no confirmed result. Do not retry actions or tools just because they appear in history. Only act on the current request.",
    JSON.stringify({ priorTurns: total, omittedTurns: omitted, turns }),
    "Current user message:",
    text,
  ].join("\n");
  return { resume, prompt, stats };
}
export type ContextStats = Awaited<ReturnType<typeof resolveContext>>["stats"];
