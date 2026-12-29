import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("assigns an external task and keeps delivery under human control", async ({ page }) => {
  test.skip(!process.env.NAVI_E2E_EXTERNAL_REF, "Requires a dedicated external fixture agent");
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: "任务中心" }).click();
  await button("新建任务").click();
  for (const [label, value] of [
    ["任务目标", `检查输入 ${crypto.randomUUID().slice(0, 8)}`],
    ["输入版本", "v1"],
    ["预期交付物", "报告"],
    ["验收标准", "说明依据"],
  ]) {
    await dialog.getByRole("textbox", { name: label, exact: true }).fill(value);
  }
  await dialog.getByLabel("执行智能体").selectOption(process.env.NAVI_E2E_EXTERNAL_REF ?? "");
  await expect(dialog.getByText(/外部服务将收到/)).toBeVisible();
  await button("保存任务").click();
  await button("开始执行").click();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible({ timeout: 15000 });
  await dialog.getByLabel("验收意见与证据").fill("已核对报告");
  await button("验收通过并交付").click();
  await expect(dialog.getByText("已交付 · 1 次执行")).toBeVisible();
});
