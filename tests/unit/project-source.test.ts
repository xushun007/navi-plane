import { expect, it } from "vitest";
import { interactivePreview } from "../../apps/web/src/features/artifacts/interactivePreview.ts";
import { staticPreview } from "../../apps/web/src/features/artifacts/staticPreview.ts";
import { projectSource } from "../../apps/web/src/features/projects/projectSource.ts";

function render(source: string, extra: Record<string, string> = {}) {
  return projectSource("index.html", { "index.html": source, ...extra });
}

it("inlines same-directory styles and scripts without executing them in the app", () => {
  const result = render(
    `<!DOCTYPE html><LINK media="screen" href="./style.css" rel="StyleSheet">
    <script defer src="app.js"></script><h1>Title</h1>
    <script src="./other.js"></script><a href="#top">Up</a>`,
    {
      "style.css": "h1{color:blue}",
      "app.js": "document.querySelector('h1').textContent='After';",
      "other.js": "console.log('first');",
    },
  );
  expect(result).toContain('<style media="screen">h1{color:blue}</style>');
  expect(result).not.toMatch(/<link|src=/);
  expect(result.indexOf("console.log")).toBeLessThan(result.indexOf("document.querySelector"));
  expect(result.indexOf("document.querySelector")).toBeLessThan(result.indexOf("</body>"));
  const preview = staticPreview(result);
  expect(preview).toMatchObject({ visible: true, dynamic: true });
  expect(preview.html).toContain("h1{color:blue}");
  expect(preview.html).not.toContain("document.querySelector");
  expect(interactivePreview(result)).toContain("connect-src 'none'");
});

it("prevents mixed-case raw text end tags from creating markup in either preview", () => {
  const html = render(
    '<link rel="stylesheet" href="a.css"><script src="a.js"></script><p>Safe</p>',
    {
      "a.css": 'p::before{content:"</StYLe ><h1>Injected</h1>"}',
      "a.js": 'const literal="</ScRiPt><h2>Injected</h2><!--<script>";',
    },
  );
  expect(html.match(/<\/script\s*>/gi)).toHaveLength(1);
  expect(html.match(/<\/style\s*>/gi)).toHaveLength(1);
  expect(html).toContain("\\x3C/ScRiPt>");
  expect(html).toContain("\\3C /StYLe >");
  expect(staticPreview(html).html).not.toContain("<h2>");
  expect(staticPreview(html).html).toContain("<p>Safe</p>");
});

it("requires own project files, including imports inside templates", () => {
  expect(() => projectSource("missing.html", {})).toThrow(/missing.html/);
  expect(() => render('<template><script src="missing.js"></script></template>')).toThrow(
    /missing.js/,
  );
  expect(() => render('<link rel="stylesheet" href="missing.css">')).toThrow(/missing.css/);
  const files = Object.create({ "inherited.js": "alert(1)" });
  files["index.html"] = '<script src="inherited.js"></script>';
  expect(() => projectSource("index.html", files)).toThrow(/inherited.js/);
});

it("rejects external resources and references outside the flat project", () => {
  for (const url of [
    "https://example.org/a.js",
    "//example.org/a.js",
    "../a.js",
    "/a.js",
    "a\\b.js",
    "javascript:evil.js",
    "folder/a.js",
    "%2fremote.js",
    "data:text/javascript,x.js",
  ]) {
    expect(() => render(`<script src="${url}"></script>`, { [url]: "test" })).toThrow(/外部资源/);
  }
  for (const source of [
    '<link rel="stylesheet" href="//cdn.test/style.css">',
    '<img src="https://example.org">',
    '<svg><image href="//test"/></svg>',
    '<base href="/">',
    '<meta http-equiv="refresh" content="0;url=/">',
    '<p style="background:url(//example.org)">',
    '<style>@import "remote.css"</style>',
  ]) {
    expect(() => render(source)).toThrow(/外部资源/);
  }
  expect(() =>
    render('<link rel="stylesheet" href="a.css">', {
      "a.css": "p{background:u\\72l(//example.org)}",
    }),
  ).toThrow(/外部资源/);
});

it("bounds repeated references before joining the generated source", () => {
  expect(() =>
    render('<script src="a.js"></script>'.repeat(30), { "a.js": " ".repeat(100000) }),
  ).toThrow(/过大/);
});
