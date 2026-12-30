import { constants } from "node:fs";
import { copyFile, mkdir, opendir } from "node:fs/promises";
import { join } from "node:path";
import type { Execution, Publication } from "@navi/protocol/internal";
import {
  checkedEntry,
  optionalEntry,
  prepareWorkspace,
  uuid,
  WorkspaceError,
} from "../../workspace/workspace.ts";

export function claudeSession(state: Execution["harnessState"]) {
  if (!state) return null;
  if (state.format !== "claude-v1") throw new WorkspaceError();
  return uuid(state.ref);
}

// Copy only the selected native fork. Never import configuration, credentials,
// unrelated attempts or the growing set of previous project directories.
async function copyTranscript(source: string, target: string, id: string, device: number) {
  const config = join(source, ".claude");
  const next = join(target, ".claude");
  await mkdir(next, { mode: 0o700 });
  if (!(await optionalEntry(config, device))) return false;
  const projects = join(config, "projects");
  if (!(await optionalEntry(projects, device))) return false;
  for await (const project of await opendir(projects)) {
    const dir = join(projects, project.name);
    if (!(await checkedEntry(dir, device)).isDirectory()) continue;
    const path = join(dir, `${id}.jsonl`);
    const stat = await optionalEntry(path, device);
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1) throw new WorkspaceError();
    if (!stat.size) return false;
    const dest = join(next, "projects", project.name);
    await mkdir(dest, { recursive: true, mode: 0o700 });
    await copyFile(path, join(dest, `${id}.jsonl`), constants.COPYFILE_EXCL);
    return true;
  }
  return false;
}

type Input = Pick<
  Execution,
  | "workspaceKey"
  | "transcriptVersion"
  | "sessionId"
  | "workspaceVersion"
  | "workCheckpoint"
  | "harnessState"
>;
export async function prepareClaudeWorkspace(input: Input, signal?: AbortSignal) {
  const resume = claudeSession(input.harnessState);
  const attempt = await prepareWorkspace(input, signal);
  const { source, home, device } = attempt;
  const config = join(home, ".claude");
  try {
    if (resume) {
      if (!source) throw new WorkspaceError();
      await copyTranscript(source, home, resume, device);
    } else await mkdir(config, { mode: 0o700 });
    signal?.throwIfAborted();
    return {
      home,
      cwd: attempt.cwd,
      config,
      discard: attempt.discard,
      checkpoint: attempt.checkpoint,
      snapshot,
    };
  } catch (error) {
    await attempt.discard();
    throw error;
  }
  async function snapshot(id: string, publishTranscript = true): Promise<Publication> {
    // A late, unconsumed SDK message can be written to the transcript after
    // result. Preserve the files and let PostgreSQL supply confirmed history.
    if (!publishTranscript)
      return { workspaceVersion: await attempt.snapshot(), harnessState: null };
    const ref = uuid(id);
    const workspaceVersion = await attempt.snapshot(async (target) => {
      if (!(await copyTranscript(home, target, ref, device))) throw new WorkspaceError();
    });
    return { workspaceVersion, harnessState: { format: "claude-v1", ref } };
  }
}
