import { glob, lstat } from "node:fs/promises";
import type { Execution } from "@navi/protocol/internal";
import { recoverContext } from "../context.ts";

import { claudeSession } from "./workspace.ts";

export { type ContextStats, fitHistory, recoveryByteLimit } from "../context.ts";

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
  const { history } = input;
  const native = claudeSession(input.harnessState);
  // Direct adapter callers without a database snapshot retain native SDK semantics.
  const resume = native && history?.total && !(await hasTranscript(config, native)) ? null : native;
  return recoverContext(input, native, resume);
}
