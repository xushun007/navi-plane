import { expect, it } from "vitest";
import { staticPreview } from "../../apps/web/src/features/artifacts/staticPreview.ts";
import { artifact } from "../../packages/protocol/src/files.ts";

it("limits HTML outputs to supported names and bounded UTF-8 text", () => {
  const content = "<!doctype html><h1>月报</h1>";
  expect(artifact.safeParse({ name: "月报.HTML", content }).success).toBe(true);
  for (const name of [
    "report.html.js",
    "style.css",
    "report.svg",
    "app.tsx",
    "data.yaml",
    "README",
  ])
    expect(artifact.safeParse({ name, content }).success).toBe(true);
  for (const name of [
    "../report.html",
    "index.html:stream",
    ".html",
    "CON.txt",
    "bad\u202ejs",
    "a.",
  ])
    expect(artifact.safeParse({ name, content }).success).toBe(false);
  expect(artifact.safeParse({ name: "report.html", content: "x".repeat(128001) }).success).toBe(
    false,
  );
});

it("retains formatting and inert text, stripping active markup and URL attributes", () => {
  const { html, dynamic, visible } = staticPreview(`
    <base href="https://invalid.test"><meta http-equiv="refresh" content="0;url=/">
    <style>h1 { color: blue }</style><h1 onclick="alert(1)">月报</h1>
    <a href="/v1/sessions" ping="/log" target="_blank">link</a>
    <pre>&lt;img src=x onerror=alert(1)&gt;</pre>
    <img srcset="evil" src="https://invalid.test">
    <form action="/"><input></form><script>location='/'</script>
    <svg><foreignObject><iframe src="/"></iframe></foreignObject></svg>
  `);
  expect(dynamic && visible).toBe(true);
  expect(html).toContain("<h1>月报</h1>");
  expect(html).toContain("<a>link</a>");
  expect(html).toContain("&lt;img");
  expect(html).not.toMatch(/invalid\.test|<script|<form|<svg|<iframe|srcset|refresh|onclick|href=/);
  expect(html.indexOf("default-src 'none'")).toBeLessThan(html.indexOf("<style>"));
});

it("flags script-only pages and refuses deeply nested previews", () => {
  expect(staticPreview("<canvas></canvas><script>draw()</script>")).toMatchObject({
    dynamic: true,
    visible: false,
  });
  expect(() => staticPreview("<div>".repeat(200))).toThrow(/nesting/);
});

it("stages ordinary source formats with idempotent retries and no implicit overwrites", async () => {
  const { fileTool } = await import("../../apps/agent-server/src/tools/artifacts.ts");
  const controller = new AbortController();
  const { files, stage } = fileTool(controller.signal);
  const input = { name: "index.html", content: "<h1>test</h1>" };
  expect((await stage(input)).isError).toBe(false);
  expect((await stage(input)).isError).toBe(false);
  expect((await stage({ ...input, name: "INDEX.HTML" })).isError).toBe(true);
  expect((await stage({ ...input, content: "new" })).isError).toBe(true);
  expect((await stage({ name: "app.js", sourcePath: "/work/app.js" })).isError).toBe(true);
  expect((await stage({ ...input, sourcePath: "style.css" })).isError).toBe(true);
  expect((await stage({ name: "app.js", content: "binary\0" })).isError).toBe(true);
  for (const name of ["app.js", "style.css", "code.py", "README"])
    expect((await stage({ name, content: "text" })).isError).toBe(false);
  expect((await stage({ name: "more.txt", content: "text" })).isError).toBe(true);
  expect(files).toHaveLength(5);
});
