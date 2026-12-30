import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function showFiles(
  page: Page,
  sources: Record<string, string>,
  corrupt = false,
  kind = "output",
) {
  const sessionId = crypto.randomUUID();
  const files = Object.entries(sources).map(([name, text]) => ({
    name,
    id: crypto.randomUUID(),
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
    kind,
  }));
  for (const file of files)
    await page.route(`**/v1/sessions/${sessionId}/files/${file.id}`, (route) => {
      const body =
        corrupt && (file.name === "app.js" || file.name === "readme.md")
          ? "invalid"
          : sources[file.name];
      if (file.name === "app.js" || file.name === "readme.md") corrupt = false;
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
  await page.goto(`/c/${sessionId}`);
  return { sessionId, files };
}
async function openProject(page: Page, sources: Record<string, string>, corrupt = false) {
  await showFiles(page, sources, corrupt);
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

for (const kind of ["input", "output"])
  test(`opens ${kind} Markdown safely with original source and download`, async ({ page }) => {
    if (kind === "input") await page.setViewportSize({ width: 390, height: 844 });
    const source = [
      "## 标题预览测试",
      "",
      "**加粗**",
      "",
      "| 名称 | 数量 |",
      "| --- | ---: |",
      "| 苹果 | 12 |",
      "",
      "```js",
      "console.log('hello preview');",
      "```",
      "",
      "![remote](https://example.org/tracker)",
      "",
      "<script>alert(1)</script>",
    ].join("\n");
    await showFiles(page, { "readme.md": source }, true, kind);
    await page.getByRole("button", { name: /readme.md.*预览/ }).click();
    const dialog = page.getByRole("dialog", { name: "readme.md" });
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "重试" }).click();
    await expect(dialog.getByRole("heading", { name: "标题预览测试" })).toBeVisible();
    await expect(dialog.getByRole("cell", { name: "苹果" })).toBeVisible();
    await expect(dialog.locator("pre code")).toContainText("hello preview");
    await expect(dialog.locator("pre code .tok-string")).toHaveText("'hello preview'");
    await expect(dialog.locator("script,img")).toHaveCount(0);
    await dialog.getByRole("button", { name: "源码" }).click();
    expect(await dialog.locator("pre").textContent()).toBe(source);
    await expect(dialog.locator(".tok-heading").first()).toBeVisible();
    await dialog.getByRole("button", { name: "返回预览" }).click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("link", { name: "下载 readme.md" }).click();
    expect(await readFile(await (await download).path(), "utf8")).toBe(source);
  });

test("previews a standalone TSX default export after confirmation and opens its source card", async ({
  page,
}) => {
  const source =
    "import {useState} from 'react';export default function Counter(){const [n,set]=useState<number>(7); return <button onClick={()=>set(n+1)}>{n}</button>}";
  await showFiles(page, { "Counter.tsx": source });
  await expect(page.getByRole("link", { name: "下载 Counter.tsx" })).toHaveAttribute(
    "download",
    "Counter.tsx",
  );
  await page.getByRole("button", { name: /Counter\.tsx.*源码/ }).click();
  const dialog = page.getByRole("dialog", { name: "项目预览" });
  await expect(dialog.locator("code")).toHaveText(source);
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await dialog.getByText("返回预览").click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await dialog.getByText("运行交互预览", { exact: true }).click();
  await dialog.getByText("确认运行").click();
  const button = dialog.frameLocator("iframe").frameLocator("iframe").getByRole("button");
  await expect(button).toHaveText("7");
  await button.click();
  await expect(button).toHaveText("8");
});

test("opens the requested source tab and mounts a named JSX export with local imports", async ({
  page,
}) => {
  const styles = "button {color:rgb(1,2,3)}";
  const component = "export const Label = () => <button>label</button>;";
  await showFiles(page, {
    "App.jsx":
      "import './style.css';import {Label} from './Label';export function App(){return <Label/>}",
    "Label.jsx": component,
    "style.css": styles,
  });
  const dialog = page.getByRole("dialog", { name: "项目预览" });
  await page.getByRole("button", { name: /style\.css.*源码/ }).click();
  await expect(dialog.locator("code")).toHaveText(styles);
  await page.getByRole("button", { name: /Label\.jsx.*源码/ }).click();
  await expect(dialog.locator("code")).toHaveText(component);
  await page.getByRole("button", { name: /预览项目/ }).click();
  await dialog.getByText("运行交互预览", { exact: true }).click();
  await dialog.getByText("确认运行").click();
  await expect(
    dialog.frameLocator("iframe").frameLocator("iframe").getByRole("button", { name: "label" }),
  ).toHaveCSS("color", "rgb(1, 2, 3)");
});

test("keeps standalone TSX source available when its imports are unsupported", async ({ page }) => {
  const source = "import Foo from 'external'; export default function App(){return <Foo/>}";
  const dialog = await openProject(page, { "App.tsx": source });
  await expect(dialog.getByRole("alert")).toContainText("不支持");
  await expect(dialog.locator("code")).toHaveText(source);
  await expect(dialog.locator("iframe")).toHaveCount(0);
});

test("keeps a project read-only when version history is unavailable", async ({ page }) => {
  const dialog = await openProject(page, sources);
  await expect(dialog.getByText("原始文件", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "项目源码" }).click();
  await expect(dialog.locator("code")).toContainText("本地网页");
  await dialog.getByText("style.css", { exact: true }).first().click();
  await expect(dialog.locator("code")).toHaveText(sources["style.css"]);
  await expect(dialog.locator("[contenteditable=true],textarea")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /编辑|保存|恢复/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "返回预览" }).click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("本地网页");
  await dialog.getByRole("button", { name: "项目源码" }).click();
  await expect(dialog.locator("code")).toHaveText(sources["style.css"]);
});

test("keeps broken TSX read-only and never enables scripts", async ({ page }) => {
  const invalid = "export default () => <div>missing close";
  const dialog = await openProject(page, { "App.tsx": invalid });
  await expect(dialog.getByRole("alert")).toContainText("无法编译");
  await expect(dialog.locator("code")).toHaveText(invalid);
  await expect(dialog.locator("iframe,[contenteditable=true],textarea")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /编辑|保存|运行交互预览/ })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "下载项目 ZIP" })).toBeVisible();
});

test("compares verified project versions without offering to restore or modify them", async ({
  page,
}) => {
  await page.route("**/v1/me", (route) =>
    route.fulfill({ json: { tenantId: "local", ownerId: "local" } }),
  );
  await page.route("**/v1/capabilities", (route) => route.fulfill({ json: { target: null } }));
  const { sessionId, files } = await showFiles(page, sources);
  const path = `**/v1/sessions/${sessionId}/files/`;
  const source = "<h1>第二版标题</h1>";
  const latest = {
    ...files[0],
    id: crypto.randomUUID(),
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
  };
  await page.route(path + latest.id, (route) => route.fulfill({ body: source }));
  const methods: string[] = [];
  await page.route(`${path + files[0].id}/project-versions`, async (route) => {
    methods.push(route.request().method());
    await route.fulfill({ json: [files, [latest, ...files.slice(1)]] });
  });
  await page.getByRole("button", { name: /预览项目/ }).click();
  const dialog = page.getByRole("dialog", { name: "项目预览" });
  const select = dialog.getByRole("combobox", { name: "项目版本" });
  await expect(select).toHaveValue("1");
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("第二版标题");
  await expect(dialog.getByRole("button", { name: /编辑|保存|恢复/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "对比", exact: true }).click();
  const diff = page.getByRole("dialog", { name: "项目差异" });
  expect(await diff.evaluate((el) => el.clientWidth / innerWidth)).toBeCloseTo(0.9, 2);
  await expect(diff.locator("pre")).toContainText("+<h1>第二版标题");
  await page.getByRole("button", { name: "关闭对比" }).click();
  await select.selectOption("0");
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("本地网页");
  await expect(dialog.getByRole("button", { name: /编辑|保存|恢复/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "项目源码" }).click();
  await expect(dialog.getByRole("tabpanel").locator("code")).toHaveText(sources["index.html"]);
  await expect(dialog.locator("[contenteditable=true],textarea")).toHaveCount(0);
  expect(methods).toEqual(["GET"]);
});

test("opens Python and JSON as read-only highlighted source without executing markup", async ({
  page,
}) => {
  const python = "def greet(name):\r\n    return '<img src=x>'  # 问候\r\n\r\n";
  await showFiles(page, { "demo.PY": python, "meta.json": '{"count":42}' });
  await page.getByRole("button", { name: /demo.PY.*预览/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".tok-keyword").first()).toHaveText("def");
  await expect(dialog.locator(".tok-comment")).toHaveCSS("font-style", "italic");
  expect(await dialog.locator("code").textContent()).toBe(python);
  await expect(dialog.locator("img,iframe,[contenteditable=true]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭预览" }).click();
  await page.getByRole("button", { name: /meta.json.*预览/ }).click();
  await expect(dialog.locator(".tok-number")).toHaveText("42");
  await expect(dialog.locator(".tok-keyword")).toHaveCount(0);
});

test("keeps literal source available when the syntax module cannot load", async ({ page }) => {
  const source = "SELECT '<script>bad()</script>' AS sample;\r\n  ";
  let blocked = false;
  await page.route(
    /\/(assets\/language-[^/]+\.js|src\/shared\/code\/language\.ts)(\?.*)?$/,
    (route) => {
      blocked = true;
      return route.abort();
    },
  );
  await showFiles(page, { "report.sql": source });
  await page.getByRole("button", { name: /report.sql.*预览/ }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => blocked).toBe(true);
  expect(await dialog.locator("code").textContent()).toBe(source);
  await expect(dialog.locator("iframe,script")).toHaveCount(0);
});
