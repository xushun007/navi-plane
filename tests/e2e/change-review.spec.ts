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
   root.render(createElement(ChangeReview,{original:${JSON.stringify(original)},proposed:${JSON.stringify(proposed)},readOnly,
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
  await check(proposed, 2);
  return check;
}
test("reviews individual chunks without changing mixed line endings or a missing final newline", async ({
  page,
}) => {
  const check = await mount(page);
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "接受", exact: true }).first().click();
  await check(proposed, 1);
  await page.locator("#toggle").click();
  await expect(page.getByRole("button", { name: "全部拒绝" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "拒绝", exact: true })).toBeDisabled();
  await page.locator("#toggle").click();
  await page.getByRole("button", { name: "全部拒绝" }).click();
  await check(original.replace("old", "new"), 0);
});
test("accepts remaining changes while preserving a previous rejection", async ({ page }) => {
  const check = await mount(page);
  await page.getByRole("button", { name: "拒绝", exact: true }).first().press("Enter");
  await check(proposed.replace("new", "old"), 1);
  await page.getByRole("button", { name: "全部接受" }).click();
  await check(proposed.replace("new", "old"), 0);
});
