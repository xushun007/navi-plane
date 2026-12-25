import { expect, type Page, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

test.use({ channel: "chrome" });
let vite: ViteDevServer;
test.beforeAll(async () => {
  vite = await createServer({
    root: "apps/web",
    configFile: false,
    cacheDir: "node_modules/.vite-review-test",
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    logLevel: "error",
    optimizeDeps: {
      noDiscovery: true,
      include: [
        "react",
        "react/jsx-dev-runtime",
        "react/jsx-runtime",
        "react-dom/client",
        "@codemirror/language",
        "@codemirror/language-data",
        "@lezer/highlight",
        "@codemirror/merge",
        "@codemirror/view",
        "@codemirror/state",
      ],
    },
  });
  await vite.listen();
});
test.afterAll(async () => {
  await vite?.close();
});
const original = "keep\r\nold\r\nshared\nshared\nshared\nlast";
const proposed = "keep\r\nnew\r\nshared\nshared\nshared\nfinal";
async function mount(page: Page) {
  const origin = vite.resolvedUrls?.local[0];
  if (!origin) throw new Error("Missing test origin");
  const result = await vite.transformIndexHtml(
    "/test.html",
    `<!doctype html><div id="review"></div>
 <output id="result"></output><button id="toggle">Lock</button>
 <script type="module">
 import {createElement} from "react";
 import {createRoot} from "react-dom/client";
 import {ChangeReview} from "/src/features/artifacts/ChangeReview.tsx";
 const root=createRoot(document.getElementById("review"));
 let readOnly=false;
 function draw(){
   root.render(createElement(ChangeReview,{path:"source.js",original:${JSON.stringify(original)},proposed:${JSON.stringify(proposed)},readOnly,
     onChange(value,pending){document.getElementById("result").textContent=JSON.stringify({value,pending})}
   }));
 }
 document.getElementById('toggle').onclick=()=>{readOnly=!readOnly;draw()};
 draw();
 </script>`,
  );
  await page.route(`${origin}test.html`, (route) =>
    route.fulfill({ body: result, contentType: "text/html" }),
  );
  await page.goto(`${origin}test.html`);
  const check = (value: string, pending: number) =>
    expect(page.locator("#result")).toHaveText(JSON.stringify({ value, pending }));
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  return check;
}
test("only approves complete agent files, preserving exact source and line endings", async ({
  page,
}) => {
  const check = await mount(page);
  await expect(page.locator(".cm-chunkButtons button")).toHaveCount(0);
  await page.getByRole("button", { name: "接受此文件" }).click();
  await check(proposed, 0);
  await page.locator("#toggle").click();
  await expect(page.getByRole("button", { name: "保留原文件" })).toHaveCount(0);
  await page.locator("#toggle").click();
  await page.getByRole("button", { name: "保留原文件" }).click();
  await check(original, 0);
});
