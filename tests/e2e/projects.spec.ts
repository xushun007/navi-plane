import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function openProject(page: Page, sources: Record<string, string>, corrupt = false) {
  const sessionId = crypto.randomUUID();
  const files = Object.entries(sources).map(([name, text]) => ({
    name,
    id: crypto.randomUUID(),
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
    kind: "output",
  }));
  for (const file of files)
    await page.route(`**/v1/sessions/${sessionId}/files/${file.id}`, (route) => {
      const body = corrupt && file.name === "app.js" ? "invalid" : sources[file.name];
      if (file.name === "app.js") corrupt = false;
      return route.fulfill({ body });
    });
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "网页", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({
      json: [
        {
          id: crypto.randomUUID(),
          sessionId,
          status: "SUCCEEDED",
          text: "生成项目",
          answer: "已生成",
          sequence: 5,
          started: 1000,
          finished: 2000,
          files,
        },
      ],
    }),
  );
  await page.goto(`/#${sessionId}`);
  await page.getByRole("button", { name: /预览项目/ }).click();
  return page.getByRole("dialog", { name: "项目预览" });
}
const sources = {
  "index.html":
    '<link rel="stylesheet" href="./style.css"><script defer src="app.js"></script><h1>本地网页</h1><button>0</button>',
  "style.css": "h1{color:rgb(12,34,56)}",
  "app.js": "document.querySelector('button').onclick=function(){this.textContent='1'}",
};
test("checks all project files, runs only after consent, switches source and downloads ZIP", async ({
  page,
}) => {
  const dialog = await openProject(page, sources, true);
  await expect(dialog.getByRole("alert")).toContainText("校验失败");
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await dialog.getByText("重试").click();
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveCSS(
    "color",
    "rgb(12, 34, 56)",
  );
  await dialog.getByText("运行交互预览").click();
  await dialog.getByText("确认运行").click();
  const button = dialog.frameLocator("iframe").frameLocator("iframe").getByRole("button");
  await button.click();
  await expect(button).toHaveText("1");
  await dialog.getByText("项目源码", { exact: true }).click();
  await dialog.getByText("app.js", { exact: true }).first().click();
  await expect(dialog.locator("code")).toContainText("querySelector");
  await expect(dialog.locator("iframe")).toHaveCount(0);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载项目 ZIP" }).click();
  const zip = await pending;
  expect(zip.suggestedFilename()).toBe("project.zip");
  expect((await readFile(await zip.path())).subarray(0, 2).toString()).toBe("PK");
  await dialog.getByText("返回预览").click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
});
test("keeps project source available when a dependency is missing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const dialog = await openProject(page, {
    "index.html": sources["index.html"],
    "style.css": sources["style.css"],
  });
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "项目源码" })).toBeVisible();
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "下载项目 ZIP" })).toBeInViewport();
});

test("runs a local React project only after confirmation", async ({ page }) => {
  const dialog = await openProject(page, {
    "main.tsx":
      "import {createRoot} from 'react-dom/client'; import App from './App'; import './style.css'; createRoot(document.getElementById('root')!).render(<App/>);",
    "App.tsx":
      "import {useState} from 'react'; export default function App(){const [n,set]=useState<number>(0);return <button onClick={()=>set(n+1)}>{n}</button>}",
    "style.css": "button {color:rgb(10, 20, 30)}",
  });
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await dialog.getByText("运行交互预览", { exact: true }).click();
  await dialog.getByText("确认运行").click();
  const button = dialog.frameLocator("iframe").frameLocator("iframe").getByRole("button");
  await expect(button).toHaveText("0");
  await expect(button).toHaveCSS("color", "rgb(10, 20, 30)");
  await button.click();
  await expect(button).toHaveText("1");
});

test("keeps unsupported React projects available as source", async ({ page }) => {
  const dialog = await openProject(page, { "main.jsx": "import './missing.jsx';" });
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "项目源码" })).toBeVisible();
  await expect(dialog.locator("iframe")).toHaveCount(0);
});
