import { expect, it } from "vitest";
import { compareWork } from "../../apps/agent-server/src/workspace/changes.ts";

function state(files: Record<string, string>, directories: string[] = []) {
  return {
    files: Object.entries(files).map(([name, text]): [string, string] => [
      `/work/${name}`,
      Buffer.from(text).toString("base64"),
    ]),
    directories: directories.map((name) => `/work/${name}`),
  };
}
it("distinguishes absent, empty, binary and large paths, preserving exact text", () => {
  const before = state({ empty: "", stable: "same", text: "old\r\n", binary: "\0x" });
  const after = state(
    { added: "", stable: "same", text: "new\n", binary: "\0y", huge: "x".repeat(262145) },
    ["dir"],
  );
  expect(compareWork(before, after)).toMatchObject([
    { path: "added", kind: "added", lines: { added: 0, deleted: 0 } },
    { path: "binary", format: "binary", lines: null },
    { path: "dir", format: "directory", lines: null },
    { path: "empty", kind: "deleted", lines: { added: 0, deleted: 0 } },
    { path: "huge", format: "large", lines: null },
    { path: "text", kind: "modified", lines: { added: 1, deleted: 1 } },
  ]);
  expect(compareWork(before, after, "text")).toEqual({ before: "old\r\n", after: "new\n" });
  for (const path of ["huge", "binary", "stable", "dir", "absent"])
    expect(compareWork(before, after, path)).toBeUndefined();
});
