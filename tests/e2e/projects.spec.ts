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
  await page.goto(`/#${sessionId}`);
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
    await expect(dialog.locator("script,img")).toHaveCount(0);
    await dialog.getByRole("button", { name: "源码" }).click();
    expect(await dialog.locator("pre").textContent()).toBe(source);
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

test("edits two project files, previews a draft without autorun, and confirms discard", async ({
  page,
}) => {
  const dialog = await openProject(page, sources);
  await dialog.getByRole("button", { name: "编辑项目" }).click();
  const editor = dialog.locator(".cm-content[contenteditable=true]");
  const replace = async (text: string) => {
    await editor.focus();
    await editor.press("ControlOrMeta+a");
    await page.keyboard.insertText(text);
    await expect(editor).toHaveText(text);
  };
  await replace(
    '<link rel="stylesheet" href="./style.css"><script src="./app.js"></script><h1>新页面</h1>',
  );
  await expect(dialog.getByText("草稿未保存")).toBeVisible();
  await dialog.getByText("style.css", { exact: true }).first().click();
  await replace("h1{color:rgb(21,30,40)}");
  await dialog.getByRole("button", { name: "预览草稿" }).click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  const heading = dialog.frameLocator("iframe").getByRole("heading");
  await expect(heading).toHaveText("新页面");
  await expect(heading).toHaveCSS("color", "rgb(21, 30, 40)");
  const pending = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载项目 ZIP" }).click();
  const download = await pending;
  const bytes = await readFile(await download.path());
  expect(bytes.includes(Buffer.from("style.css"))).toBe(true);
  await dialog.getByRole("button", { name: "继续编辑" }).click();
  await expect(editor).toHaveText("h1{color:rgb(21,30,40)}");
  page.once("dialog", (confirm) => confirm.dismiss());
  await dialog.getByRole("button", { name: "关闭预览" }).click();
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: /index\.html.*源码/ }).click();
  await expect(editor).toContainText("新页面");
  page.once("dialog", (confirm) => confirm.accept());
  await dialog.getByRole("button", { name: "放弃修改" }).click();
  await expect(dialog.locator("code")).toContainText("本地网页");
});

test("recovers from a broken draft without discarding source or enabling scripts", async ({
  page,
}) => {
  const dialog = await openProject(page, { "App.tsx": "export default ()=><div>first</div>" });
  await dialog.getByRole("button", { name: "编辑项目" }).click();
  const editor = dialog.locator(".cm-content[contenteditable=true]");
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  const invalid = "export default () => <div>missing close";
  await page.keyboard.insertText(invalid);
  await dialog.getByRole("button", { name: "预览草稿" }).click();
  await expect(dialog.getByRole("alert")).toContainText("无法编译");
  await expect(editor).toHaveText(invalid);
  await expect(dialog.locator("iframe")).toHaveCount(0);
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText("export default ()=><h1>fixed</h1>");
  await dialog.getByRole("button", { name: "预览草稿" }).click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await dialog.getByText("运行交互预览", { exact: true }).click();
  await dialog.getByText("确认运行").click();
  await expect(
    dialog.frameLocator("iframe").frameLocator("iframe").getByRole("heading"),
  ).toHaveText("fixed");
});

test("saves a project, compares verified sources and restores a past version", async ({ page }) => {
  const { sessionId, files } = await showFiles(page, sources);
  const versions = [files];
  const path = `**/v1/sessions/${sessionId}/files/`;
  let stale = true;
  await page.route(`${path + files[0].id}/project-versions`, async (route) => {
    if (route.request().method() === "POST") {
      if (stale) {
        stale = false;
        return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
      }
      const data = route.request().postDataJSON();
      expect(data.baseVersion).toBe(versions.length);
      const next = [];
      for (const { name, content } of data.files) {
        const id = crypto.randomUUID();
        await page.route(path + id, (r) => r.fulfill({ body: content }));
        next.push({
          name,
          id,
          kind: "output",
          bytes: Buffer.byteLength(content),
          sha256: createHash("sha256").update(content).digest("hex"),
        });
      }
      versions.push(next);
    }
    await route.fulfill({ json: versions });
  });
  await page.getByRole("button", { name: /预览项目/ }).click();
  const dialog = page.getByRole("dialog", { name: "项目预览" });
  await dialog.getByRole("button", { name: "编辑项目" }).click();
  const editor = dialog.locator(".cm-content[contenteditable=true]");
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText("<h1>第二版标题</h1>");
  await dialog.getByRole("button", { name: "保存为新版" }).click();
  await expect(dialog.getByRole("alert")).toContainText("较新版本");
  await expect(editor).toContainText("第二版标题");
  await dialog.getByRole("button", { name: "保存为新版" }).click();
  const select = dialog.getByRole("combobox", { name: "项目版本" });
  await expect(select).toHaveValue("1");
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("第二版标题");
  await dialog.getByRole("button", { name: "对比", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "项目差异" }).locator("pre")).toContainText(
    "+<h1>第二版标题",
  );
  await page.getByRole("button", { name: "关闭对比" }).click();
  await select.selectOption("0");
  await expect(dialog.getByRole("button", { name: "编辑项目" })).toHaveCount(0);
  page.once("dialog", (d) => d.accept());
  await dialog.getByRole("button", { name: "恢复此版" }).click();
  await expect(select).toHaveValue("2");
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("本地网页");
});
