import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function workspace(page: Page, running = false) {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const target = { model: "workspace-test", ref: "a".repeat(64), sandbox: true };
  const run = {
    id,
    sessionId,
    started: Date.now(),
    status: running ? "RUNNING" : "SUCCEEDED",
    finished: running ? null : Date.now(),
    text: "整理文档",
    sequence: 1,
    answer: "",
  };
  const files = new Map([
    ["src/说明.md", "# 原文\r\n"],
    [
      "src/App.tsx",
      'import React from "react"; export default function App(){return <h2>工作台</h2>}',
    ],
    ["data.bin", "\0abc"],
  ]);
  let version = "a".repeat(64);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let empty = running;
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: run.text, target }] });
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [run] });
    if (path === `/v1/runs/${id}/events`) {
      await gate;
      empty = false;
      version = "d".repeat(64);
      const event = {
        type: "tool.updated",
        steps: [{ id: crypto.randomUUID(), tool: "bash", status: "success" }],
        sequence: 2,
        runId: id,
      };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify(event)}\n\n`,
      });
    }
    const list = () =>
      route.fulfill({
        json: {
          version,
          running,
          entries: empty
            ? []
            : [
                { path: "src", kind: "directory", bytes: 0, text: false },
                ...Array.from(files, ([path, content]) => ({
                  path,
                  kind: "file",
                  bytes: Buffer.byteLength(content),
                  text: !content.includes("\0"),
                })),
              ],
        },
      });
    if (path.endsWith("/workspace")) return list();
    if (path.endsWith("/workspace/file")) {
      if (req.method() === "PUT") {
        const body = req.postDataJSON();
        if (body.version !== version)
          return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
        files.set(body.path, body.content);
        version = "b".repeat(64);
        return list();
      }
      return route.fulfill({
        contentType: "application/octet-stream",
        headers: { "Content-Disposition": "attachment; filename=data.bin" },
        body: files.get(url.searchParams.get("path") ?? ""),
      });
    }
    return route.abort();
  });
  await page.goto(`/#${sessionId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  return {
    files,
    release,
    conflict: () => {
      version = "c".repeat(64);
    },
  };
}
test("edit, review, preview and protect a stale draft", async ({ page }) => {
  const { files, conflict } = await workspace(page);
  await page.getByText("说明.md", { exact: true }).click();
  const editor = page.locator(".work-editor .cm-content");
  await expect(editor).toContainText("原文");
  await editor.locator(".cm-line").first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("修订");
  await page.getByRole("button", { name: "差异" }).click();
  await expect(page.locator(".cm-changedLine").first()).toBeVisible();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: /修订/ })).toBeVisible();
  const save = page.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  expect(files.get("src/说明.md")).toBe("# 原文修订\r\n");
  await editor.click();
  await page.keyboard.insertText("草稿");
  conflict();
  await save.click();
  await expect(page.getByText("重新加载", { exact: true })).toBeVisible();
  await expect(editor).toContainText("草稿");
  await expect(save).toBeDisabled();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "关闭预览" }).click();
  await expect(editor).toBeVisible();
});
test("refreshes a running directory on tool events and keeps it read-only", async ({ page }) => {
  const { release } = await workspace(page, true);
  await expect(page.getByText(/工作区为空/)).toBeVisible();
  release();
  await page.getByText("说明.md", { exact: true }).click();
  await expect(page.locator(".work-editor .cm-content")).toHaveAttribute(
    "contenteditable",
    "false",
  );
});
test("mobile tree switches between binary download and confirmed TSX preview", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await workspace(page);
  await page.getByText("data.bin", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByLabel("下载文件").click();
  expect((await download).suggestedFilename()).toBe("data.bin");
  await page.getByLabel("切换目录").click();
  await page.getByText("App.tsx", { exact: true }).click();
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("button", { name: "运行交互预览" }).click();
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.getByRole("button", { name: "确认运行" }).click();
  await expect(
    page.frameLocator("iframe").frameLocator("iframe").getByText("工作台"),
  ).toBeVisible();
});
