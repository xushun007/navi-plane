import { expect, it } from "vitest";
import { registerTools } from "../../apps/agent-server/src/harness/claude/tools.ts";
import { fileTool } from "../../apps/agent-server/src/tools/artifacts.ts";
import { projectTools } from "../../apps/agent-server/src/tools/project-tools.ts";
import { reviewTools } from "../../apps/agent-server/src/tools/review.ts";

it("validates file inputs and cancellation before staging through a direct invocation", async () => {
  const run = new AbortController();
  const storage = fileTool(run.signal);
  const [save] = storage.group.tools;
  const input = { name: "readme.md", content: "one" };
  expect((await save.invoke({ ...input, sourcePath: "/work/private" })).isError).toBe(true);
  expect((await save.invoke({ name: input.name })).isError).toBe(true);
  expect((await save.invoke(input, { signal: AbortSignal.abort() })).isError).toBe(true);
  expect(storage.files).toEqual([]);
  expect((await save.invoke(input)).isError).toBe(false);
  run.abort();
  expect((await save.invoke({ ...input, name: "other.md" })).isError).toBe(true);
  expect(storage.files).toEqual([input]);
});

it("executes draft and history tools without registration and preserves SDK names on registration", async () => {
  const source = [{ name: "a.md", content: "first" }];
  const project = projectTools(source, new AbortController().signal);
  const [list, read, edit] = project.group.tools;
  expect((await list.invoke({})).content[0].text).toContain("a.md");
  expect(
    (await edit.invoke({ name: "a.md", old_string: "first", new_string: "next" })).isError,
  ).toBe(false);
  expect((await read.invoke({ name: "a.md" })).content[0].text).toContain("next");
  expect(source[0].content).toBe("first");
  const history = reviewTools({ total: 1, gaps: 1, turns: [] });
  expect((await history.tools[0].invoke({ turn: 0 })).isError).toBe(true);
  expect(JSON.parse((await history.tools[0].invoke({})).content[0].text)).toMatchObject({
    unavailable: true,
  });
  const { names } = registerTools([project.group, history]);
  expect(Object.fromEntries(names)).toEqual({
    mcp__project__list_files: "project.list_files",
    mcp__project__read_file: "project.read_file",
    mcp__project__edit_file: "project.edit_file",
    mcp__history__review_run: "history.review_run",
  });
  expect(() => registerTools([history, history])).toThrow("Duplicate tool group");
  expect(() => registerTools([{ name: "group", tools: [list, list] }])).toThrow(
    "Duplicate tool name",
  );
});
