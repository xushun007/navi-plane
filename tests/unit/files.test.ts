import { expect, it } from "vitest";
import { extract, LimitError } from "../../apps/agent-server/src/attachments/extract.ts";
import { execute } from "../../apps/agent-server/src/execution/runner.ts";
import { artifact, fileError, uploads } from "../../packages/protocol/src/index.ts";

const text = (name: string, content: string) => ({
  name,
  data: Buffer.from(content).toString("base64"),
});
it("rejects unsafe names, oversized files and invalid payloads", () => {
  for (const name of ["../secret.txt", ".env", "sub/file.md", "run.exe"])
    expect(fileError(name, 100)).toBeTruthy();
  expect(fileError("x.md", 6 * 1024 * 1024)).toBeTruthy();
  expect(artifact.safeParse({ name: "../note.md", content: "a" }).success).toBe(false);
  expect(uploads.safeParse(Array(6).fill(text("a.txt", "x"))).success).toBe(false);
  expect(uploads.safeParse([{ name: "a.txt", data: "invalid!" }]).success).toBe(false);
});
it("preserves UTF-8 and rejects binary or unbounded text", async () => {
  expect((await extract(text("文件.csv", "城市,月份\n南京,2"))).text).toBe("城市,月份\n南京,2");
  await expect(extract(text("file.txt", "x".repeat(60001)))).rejects.toThrow(LimitError);
  await expect(extract(text("file.jpg", "not an image"))).rejects.toThrow();
});
it("reports parsing failure without emitting an artifact or a reply", async () => {
  const events = [];
  for await (const event of execute(
    {
      sessionId: crypto.randomUUID(),
      text: "test",
      files: [text("x.docx", "invalid")],
      target: null,
      workspaceVersion: null,
      harnessState: null,
    },
    new AbortController(),
  ))
    events.push(event);
  expect(events.map((event) => event.type)).toEqual(["step", "step", "error"]);
  expect(events.at(-1)).toEqual({ type: "error", reason: "parse" });
});
