import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("reviews interrupted changes read-only and confirms a versioned restore", async ({ page }) => {
  const sessionId = crypto.randomUUID(),
    id = crypto.randomUUID();
  const target = { model: "fixture", ref: "a".repeat(64), sandbox: true };
  const version = "c".repeat(64);
  const run = {
    sessionId,
    id,
    status: "INTERRUPTED",
    text: "调整项目版本",
    answer: "已保存修改",
    started: Date.now() - 2000,
    finished: Date.now(),
    sequence: 2,
    workChanges: true,
  };
  const writes: unknown[] = [];
  const url = `/v1/sessions/${sessionId}/workspace/changes/${id}`;
  await page.route("**/v1/**", (route) => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    const respond = (json: unknown, status = 200) => route.fulfill({ json, status });
    if (pathname === "/v1/me") return respond({ tenantId: "local", ownerId: "local" });
    if (pathname === "/v1/capabilities") return respond({ target });
    if (pathname === "/v1/sessions") return respond([{ id: sessionId, title: run.text, target }]);
    if (pathname.endsWith("/runs")) return respond([run]);
    if (pathname === url && searchParams.has("path"))
      return respond({ before: "const version = 1;", after: "const version = 2;" });
    if (pathname === url)
      return respond({
        version,
        running: false,
        changes: [
          {
            path: "src/version.ts",
            kind: "modified",
            format: "text",
            lines: { added: 1, deleted: 1 },
          },
          { path: "image.png", kind: "added", format: "binary", lines: null },
        ],
      });
    if (pathname === `${url}/restore`) {
      writes.push(req.postDataJSON());
      return writes.length === 1
        ? respond({ code: "STALE_VERSION" }, 409)
        : respond({ version: "d".repeat(64) });
    }
    return route.abort();
  });
  await page.goto(`/c/${sessionId}`);
  await page.getByRole("button", { name: /2 项工作区变更/ }).click();
  const panel = page.getByRole("dialog", { name: "工作区变更" });
  await expect(panel.locator(".cm-editor")).toContainText("const version = 2;");
  const draft = page.getByRole("textbox", { name: "输入消息" });
  await draft.fill("已有草稿");
  const dialog = page.getByRole("dialog", { name: "行反馈" });
  const numbers = panel
    .locator(".cm-lineNumbers .cm-gutterElement:visible")
    .filter({ hasText: /^1$/ });
  await numbers.first().click();
  await expect(dialog.locator("code")).toHaveText("const version = 2;");
  await expect(dialog.getByText("添加反馈")).toBeDisabled();
  await dialog.getByLabel("修改意见").fill("x".repeat(1000));
  await expect(dialog.getByRole("alert")).toContainText("超过 1000");
  await expect(dialog.getByText("添加反馈")).toBeDisabled();
  await dialog.getByLabel("修改意见").fill("请更新版本");
  await dialog.getByText("添加反馈").click();
  await panel.getByRole("button", { name: "并排" }).click();
  await expect(panel.locator(".cm-content")).toHaveCount(2);
  await expect(panel.locator(".cm-content").first()).toContainText("version = 1");
  await expect(panel.locator('[contenteditable="true"]')).toHaveCount(0);
  await numbers.first().click();
  await expect(dialog.locator("code")).toHaveText("const version = 1;");
  await dialog.getByLabel("修改意见").fill("保留此处说明");
  await dialog.getByText("添加反馈").click();
  await panel.getByRole("button", { name: /image.png/ }).click();
  await expect(panel.getByText(/二进制文件/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "行反馈" })).toHaveCount(0);
  const append = panel.getByText("将 2 条反馈加入对话草稿");
  await draft.fill("x".repeat(999));
  await append.click();
  await expect(panel.getByRole("alert")).toContainText("超过 1000");
  await expect(draft).toHaveValue("x".repeat(999));
  await draft.fill("已有草稿");
  await append.click();
  await expect(panel).not.toBeVisible();
  await expect(draft).toHaveValue(
    "已有草稿\n\n请核对当前文件并处理以下历史变更反馈：\nsrc/version.ts:1（修改后）请更新版本\nsrc/version.ts:1（修改前）保留此处说明",
  );
  await page.getByRole("button", { name: /2 项工作区变更/ }).click();
  await expect(panel.getByText(/加入对话草稿/)).toHaveCount(0);
  const before = panel.getByRole("button", { name: "恢复到本轮修改前" });
  await before.click();
  await panel.getByRole("button", { name: "取消", exact: true }).click();
  expect(writes).toEqual([]);
  await before.click();
  const confirm = panel.getByRole("button", { name: "确认恢复整个工作区" });
  await confirm.click();
  await expect(panel.getByText(/未恢复/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 790 });
  await panel.getByRole("button", { name: /version.ts/ }).click();
  await panel.getByRole("button", { name: "行反馈" }).click();
  await dialog.getByLabel("修改意见").fill("在移动端反馈");
  await dialog.getByText("添加反馈").click();
  await panel.getByLabel("移除第 1 条反馈").click();
  await expect(panel.getByText(/加入对话草稿/)).toHaveCount(0);
  await panel.getByRole("button", { name: "恢复到本轮修改后" }).click();
  await confirm.click();
  await expect(panel.getByText(/已将 .*恢复到本轮修改后/)).toBeVisible();
  expect(writes).toEqual([
    { point: "before", version },
    { point: "after", version },
  ]);
});
