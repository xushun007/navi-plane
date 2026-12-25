import { isUtf8 } from "node:buffer";
import type { WorkChange } from "@navi/protocol/public";
import { diffLines } from "diff";
import type { z } from "zod";
import type { shellState } from "./work-file.ts";

type State = z.infer<typeof shellState>;
function files(state: State) {
  const entries = new Map<string, string | null>();
  for (const path of state.directories) entries.set(path.slice(6), null);
  for (const [path, data] of state.files) entries.set(path.slice(6), data);
  return entries;
}

export function compareWork(start: State, end: State, path?: string) {
  const before = files(start),
    after = files(end);
  const changes: WorkChange[] = [];
  const deadline = performance.now() + 100;
  const paths = path ? [path] : [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const name of paths) {
    const a = before.get(name),
      b = after.get(name);
    if (a === b) continue;
    const kind = a === undefined ? "added" : b === undefined ? "deleted" : "modified";
    const change: WorkChange = { path: name, kind, format: "directory", lines: null };
    changes.push(change);
    if (a === null || b === null) continue;
    const old = Buffer.from(a ?? "", "base64"),
      next = Buffer.from(b ?? "", "base64");
    if (!isUtf8(old) || !isUtf8(next) || old.includes(0) || next.includes(0)) {
      change.format = "binary";
      continue;
    }
    if (old.length + next.length > 262144) {
      change.format = "large";
      continue;
    }
    change.format = "text";
    const sources = { before: old.toString(), after: next.toString() };
    if (path) return sources;
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) continue;
    const diff = diffLines(sources.before, sources.after, {
      timeout: Math.min(remaining, 20),
      maxEditLength: 2000,
    });
    if (!diff) continue;
    change.lines = { added: 0, deleted: 0 };
    for (const part of diff) {
      if (part.added) change.lines.added += part.count;
      if (part.removed) change.lines.deleted += part.count;
    }
  }
  return path ? undefined : changes;
}
