import { expect, it } from "vitest";
import { projectDraft } from "../../apps/agent-server/src/tools/project-draft.ts";
import { projectNames, projectTools } from "../../apps/agent-server/src/tools/project-tools.ts";

const app = { name: "App.tsx", content: "// my title\r\nexport default () => <p>🍏 old</p>\r\n" };
const css = { name: "style.css", content: "p { color:red; background:red; }" };
const source = [app, css];
const name = app.name;
const change = { name, old_string: "old", new_string: "$& $' $1 $$" };
const signal = new AbortController().signal;

it("keeps literal edits isolated to one proposal and lists only net changes", () => {
  const draft = projectDraft(source, signal);
  const other = projectDraft(source, signal);
  expect(draft.edit(change)).toMatchObject({ changed: true, replacements: 1 });
  expect(draft.changes()).toEqual([
    { name, content: "// my title\r\nexport default () => <p>🍏 $& $' $1 $$</p>\r\n" },
  ]);
  expect(draft.read({ name })).toMatchObject(draft.changes()[0]);
  expect(
    draft.edit({ ...change, old_string: change.new_string, new_string: "updated" }),
  ).toMatchObject({ changed: true });
  expect(draft.edit({ ...change, old_string: "updated", new_string: "old" })).toMatchObject({
    changed: false,
  });
  expect(draft.changes()).toEqual([]);
  expect(other.read({ name })).toMatchObject(app);
  expect(other.changes()).toEqual([]);
});

it("rejects missing, ambiguous and overlapping matches, supporting explicit global replacement", () => {
  const draft = projectDraft(source, signal);
  const edit = { name: css.name, old_string: "red", new_string: "blue" };
  expect(draft.edit(edit)).toHaveProperty("error");
  expect(draft.edit({ ...edit, old_string: "RED" })).toHaveProperty("error");
  expect(draft.edit({ ...edit, name: "../style.css" })).toHaveProperty("error");
  expect(draft.read({ name: "/work/style.css" })).toHaveProperty("error");
  expect(draft.changes()).toEqual([]);
  expect(draft.edit({ ...edit, replace_all: true })).toMatchObject({ replacements: 2 });
  expect(draft.changes()).toEqual([
    { name: css.name, content: "p { color:blue; background:blue; }" },
  ]);
  expect(
    projectDraft([{ name, content: "aaa" }], signal).edit({
      name,
      old_string: "aa",
      new_string: "x",
    }),
  ).toHaveProperty("error");
});

it("rejects invalid or excessive changes before expansion without damaging the draft", () => {
  const content = "x".repeat(128000);
  const draft = projectDraft([{ name, content }], signal);
  expect(
    draft.edit({ name, old_string: "x", new_string: content, replace_all: true }),
  ).toHaveProperty("error");
  expect(draft.edit({ name, old_string: content, new_string: "" })).toHaveProperty("error");
  expect(() => draft.edit({ ...change, old_string: "" })).toThrow();
  expect(() => draft.edit({ ...change, new_string: "\0" })).toThrow();
  expect(draft.changes()).toEqual([]);
  expect(() => projectDraft([app, app], signal)).toThrow();
  expect(() => projectDraft([{ name: "../x", content: "x" }], signal)).toThrow();
});

it("reads paged Unicode without splitting a code point and respects cancellation", () => {
  const cancel = new AbortController();
  const draft = projectDraft([{ name, content: "🍏中文" }], cancel.signal);
  expect(draft.list()).toEqual([{ name, characters: 3, changed: false }]);
  expect(draft.read({ name, limit: 1 })).toMatchObject({ content: "🍏", nextOffset: 1 });
  expect(draft.read({ name, offset: 1 })).toMatchObject({ content: "中文", nextOffset: null });
  expect(draft.read({ name, offset: 3 })).toHaveProperty("error");
  cancel.abort();
  expect(() => draft.read({ name })).toThrow();
  expect(() => draft.edit(change)).toThrow();
  expect(() => draft.changes()).toThrow();
});

it("reports only registered names and step kinds from project tool input", () => {
  const tools = projectTools(source, signal);
  expect(tools.describe(projectNames.edit, change)).toEqual({ tool: "edit", name });
  expect(tools.describe(projectNames.list, change)).toEqual({ tool: "read" });
  expect(tools.describe(projectNames.read, { name: "untrusted", content: "private" })).toEqual({
    tool: "read",
  });
  expect(tools.describe("mcp__navi__save_file", change)).toBeUndefined();
});
