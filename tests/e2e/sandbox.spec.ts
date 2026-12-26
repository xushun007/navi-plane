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
  await trigger.click();
  await expect(panel.getByText("已释放")).toBeVisible();
  await page.evaluate((id) => {
    location.hash = id;
  }, local);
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

test("keeps uncertain guests isolated and requires confirmation to destroy", async ({ page }) => {
  const { panel, posts } = await visit(page, { ...guest, busy: true, state: "unknown" });
  await expect(panel.getByText(/会话已暂停写入/)).toBeVisible();
  await expect(panel.getByRole("button", { name: /打开终端|休眠|唤醒/ })).toHaveCount(0);
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "取消" }).click();
  expect(posts).toHaveLength(0);
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "确认销毁" }).click();
  await expect(panel.getByText("已释放")).toBeVisible();
  expect(posts).toEqual([{ action: "destroy", id: guest.id }]);
});
