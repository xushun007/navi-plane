import { type Artifact, artifact, maxFiles } from "@navi/protocol/public";
import { z } from "zod";

const name = z.string().describe("Exact filename returned by list_files.");
const pageSize = 12000;
export const readInput = z.object({
  name,
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(pageSize).optional(),
});
export const editInput = z.object({
  name,
  old_string: artifact.shape.content,
  new_string: z.union([artifact.shape.content, z.literal("")]),
  replace_all: z.boolean().optional(),
});

// A draft is local to one execution. Neither Bash state nor a previous proposal is a source.
export function projectDraft(source: Artifact[], signal: AbortSignal) {
  const base = new Map<string, string>();
  for (const file of z.array(artifact).min(1).max(maxFiles).parse(source)) {
    if (base.has(file.name)) throw new Error("Duplicate project filename");
    base.set(file.name, file.content);
  }
  const draft = new Map(base);
  function list() {
    signal.throwIfAborted();
    return Array.from(draft, ([name, text]) => ({
      name,
      characters: Array.from(text).length,
      changed: text !== base.get(name),
    }));
  }
  function read(input: z.input<typeof readInput>) {
    signal.throwIfAborted();
    const { name, offset = 0, limit = pageSize } = readInput.parse(input);
    const text = draft.get(name);
    if (text === undefined) return { error: "Unknown filename. Check list_files." };
    // Unicode code point offsets never divide a surrogate pair between reads.
    const characters = Array.from(text);
    if (offset >= characters.length) return { error: "Offset outside file. Check list_files." };
    const end = offset + limit;
    return {
      name,
      offset,
      content: characters.slice(offset, end).join(""),
      nextOffset: end < characters.length ? end : null,
    };
  }
  function edit(input: z.input<typeof editInput>) {
    signal.throwIfAborted();
    const { name, old_string: before, new_string: after, replace_all } = editInput.parse(input);
    const text = draft.get(name);
    if (text === undefined) return { error: "Unknown filename. Check list_files." };
    if (before === after) return { error: "No change. Supply different text." };
    const first = text.indexOf(before);
    if (first < 0) return { error: "Exact text not found. Read the current draft and try again." };
    if (!replace_all && text.indexOf(before, first + 1) >= 0)
      return {
        error: "Ambiguous match. Add surrounding text or use replace_all for all occurrences.",
      };
    // Bound output before joining, even if every character would expand by 128K.
    // join also treats dollar patterns in source code as literal text.
    const parts = text.split(before);
    const count = parts.length - 1;
    const length = text.length + count * (after.length - before.length);
    if (length < 1 || length > 128000)
      return { error: "The resulting file must have 1 to 128000 UTF-16 code units." };
    const content = parts.join(after);
    draft.set(name, content);
    return { name, replacements: count, changed: content !== base.get(name), pendingReview: true };
  }
  function changes() {
    signal.throwIfAborted();
    return Array.from(draft, ([name, content]) => ({ name, content })).filter(
      (file) => file.content !== base.get(file.name),
    );
  }
  return { list, read, edit, changes, has: (name: string) => base.has(name) };
}
