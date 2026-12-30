import { expect, test } from "@playwright/test";

import { guest, visit } from "./sandboxFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("shows cloud resources, pauses, resumes and confirms destruction against the displayed ID", async ({
  page,
}) => {
  const { panel, posts, trigger, local } = await visit(page);
  await expect(panel.getByText(guest.id)).toBeVisible();
  await expect(panel.getByText("空闲 30 分钟 后休眠，连续 2 小时 未使用将释放。")).toBeVisible();
  for (const text of ["运行中", "2 vCPU", "4 GiB", "2 分钟", "¥0.0104"])
    await expect(panel.getByText(text, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "休眠" }).click();
  await expect(panel.getByText("已休眠")).toBeVisible();
  await panel.getByRole("button", { name: "唤醒" }).click();
  await expect(panel.getByText("运行中")).toBeVisible();
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "取消" }).click();
  expect(posts).toHaveLength(2);
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "确认销毁" }).click();
  await expect(panel.getByText("已释放")).toBeVisible();
  expect(posts).toEqual(["pause", "resume", "destroy"].map((action) => ({ action, id: guest.id })));
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  // Switch through browser history while the sandbox modal blocks the sidebar.
  await page.getByRole("navigation").getByRole("button", { name: "本地" }).click();
  await expect(page).toHaveURL(`/c/${local}`);
  await page.goBack();
  await trigger.click();
  await expect(panel.getByText("已释放")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(`/c/${local}`);
  await expect(trigger).toHaveCount(0);
  await expect(panel).toHaveCount(0);
});

test("mobile preserves a usable panel and blocks stale, busy and unconfirmed operations", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { panel, posts, refresh, fail, update } = await visit(page, {
    ...guest,
    id: `sbx-${"a".repeat(150)}`,
    busy: true,
  });
  const pause = panel.getByRole("button", { name: "休眠" });
  await expect(pause).toBeDisabled();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  update(guest);
  await refresh.click();
  await expect(pause).toBeEnabled();
  fail(409);
  await pause.click();
  await expect(panel.getByRole("alert")).toContainText("沙箱已变更");
  await expect(pause).toBeDisabled();
  fail(0);
  await refresh.click();
  await expect(pause).toBeEnabled();
  fail(503);
  await pause.click();
  await expect(panel.getByRole("alert")).toContainText("操作结果未确认");
  fail(0);
  update({ ...guest, state: "paused" });
  await refresh.click();
  await expect(panel.getByRole("button", { name: "唤醒" })).toBeEnabled();
  expect(posts).toHaveLength(2);
});

test("polls only while open and never creates an instance from the resource panel", async ({
  page,
}) => {
  await page.clock.install();
  const { panel, posts, reads, update } = await visit(page, { ...guest, state: "empty" });
  await expect(panel.getByText("未创建")).toBeVisible();
  update(guest);
  await page.clock.fastForward(11000);
  await expect(panel.getByText("运行中")).toBeVisible();
  await panel.getByRole("button", { name: "关闭沙箱面板" }).click();
  const before = reads();
  await page.clock.fastForward(11000);
  expect(reads()).toBe(before);
  expect(posts).toHaveLength(0);
});

test("quarantines unconfirmed sandbox writers and requires explicit release", async ({ page }) => {
  const initial = { ...guest, unconfirmed: true };
  const { panel, posts } = await visit(page, initial);
  await expect(panel.getByRole("alert")).toContainText("结果尚未确认");
  await expect(panel.getByRole("button", { name: "打开终端" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "休眠" })).toBeDisabled();
  await panel.getByRole("button", { name: "销毁" }).click();
  expect(posts).toHaveLength(0);
  await panel.getByRole("button", { name: "确认销毁" }).click();
  await expect(panel.getByText("已释放", { exact: true })).toBeVisible();
  await expect(panel.getByText(/结果尚未确认/)).toHaveCount(0);
  expect(posts).toEqual([{ action: "destroy", id: guest.id }]);
});

test("allows only confirmed destruction when a pending operation cannot be verified", async ({
  page,
}) => {
  const { panel, posts } = await visit(page, { ...guest, state: "unknown", unconfirmed: true });
  await expect(panel.getByText("状态未知", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "打开终端" })).toHaveCount(0);
  await panel.getByRole("button", { name: "销毁" }).click();
  expect(posts).toHaveLength(0);
  await panel.getByRole("button", { name: "确认销毁" }).click();
  await expect(panel.getByText("已释放", { exact: true })).toBeVisible();
  expect(posts).toEqual([{ action: "destroy", id: guest.id }]);
});
