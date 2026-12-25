import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

let server: ViteDevServer;
let render: (input: ReturnType<typeof page>, signal: AbortSignal) => Promise<string>;
let canPreview: (path: string) => boolean;

beforeAll(async () => {
  server = await createServer({
    root: "apps/web",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    logLevel: "error",
  });
  const preview = await server.ssrLoadModule("/src/features/workspace/workspaceSource.ts");
  render = preview.workspaceSource;
  canPreview = preview.canPreview;
});
afterAll(() => server.close());

function page(content: string, path = "src/index.html") {
  const entries = [
    "src/style.css",
    "src/app.js",
    "src/App.tsx",
    "src/image.js",
    "style.css",
    "src/unused.tsx",
  ].map((path) => ({
    path,
    text: path !== "src/image.js",
    bytes: 32,
    kind: "file" as const,
  }));
  return {
    path,
    content,
    entries,
    load: vi.fn(
      async (file: string): Promise<string> =>
        file.endsWith("css") ? "body{color:red}" : "export default () => <p>component-label</p>",
    ),
  };
}

it("offers preview only on recognized files", () => {
  for (const path of ["ReadMe.MD", "x.markdown", "app.tsx", "index.html", "test.jsx"])
    expect(canPreview(path)).toBe(true);
  expect(canPreview("image.md.svg")).toBe(false);
});

it("resolves only referenced same-folder text once, using the draft as entry", async () => {
  const input = page(
    '<link href="./style.css" rel="stylesheet"><link href="style.css" rel="stylesheet"><p>draft</p>',
  );
  const source = await render(input, new AbortController().signal);
  expect(input.load.mock.calls).toEqual([["src/style.css"]]);
  expect(source).toContain("body{color:red}");
  expect(source).toContain("draft");
});

it("mounts the selected component even if its sibling is named App.tsx", async () => {
  const input = page(
    'import View from "./App"; export default () => <main>draft<View/></main>',
    "src/Item.tsx",
  );
  const source = await render(input, new AbortController().signal);
  expect(input.load.mock.calls).toEqual([["src/App.tsx"]]);
  expect(source).toContain("component-label");
  expect(source).toContain("draft");
});

it.each(["../app.js", "/src/app.js", "https://example.invalid/app.js", "image.js", "missing.js"])(
  "does not request inaccessible references %s",
  async (file) => {
    const input = page(`<script src="${file}"></script>`);
    await expect(render(input, new AbortController().signal)).rejects.toThrow();
    expect(input.load).not.toHaveBeenCalled();
  },
);

it("stops loading siblings when the version changes", async () => {
  const input = page('<link href="style.css" rel="stylesheet"><script src="app.js"></script>');
  const controller = new AbortController();
  input.load.mockImplementationOnce(async () => {
    controller.abort();
    return "";
  });
  await expect(render(input, controller.signal)).rejects.toThrow();
  expect(input.load.mock.calls).toEqual([["src/style.css"]]);
});
