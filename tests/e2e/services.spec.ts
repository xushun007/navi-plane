import { expect, test } from "@playwright/test";
import { guest, visit } from "./sandboxFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("separates observed ports from managed services and handles uncertain stops without retry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const { panel } = await visit(page);
  const revision = "a".repeat(64);
  const managed = { state: "running", listening: true, port: 5187, pid: 75, revision };
  const commands: unknown[] = [];
  await page.route("**/sandbox/services", (route) => {
    const body = route.request().postDataJSON();
    commands.push(body);
    const json =
      body.action === "list"
        ? {
            state: "ready",
            services: [managed, { ...managed, port: 8090, state: "external" }],
            truncated: false,
          }
        : body.action === "logs"
          ? { state: "logs", log: "<b>log</b>" }
          : { state: "unknown" };
    return route.fulfill({ json });
  });
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  await button("服务").click();
  await expect(panel.getByText(/非托管/)).toBeVisible();
  await expect(button("停止")).toHaveCount(1);
  await button("日志").click();
  await expect(panel.getByRole("log")).toHaveText("<b>log</b>");
  await button("停止").click();
  await button("取消").click();
  expect(commands).toHaveLength(2);
  await button("停止").click();
  await button("确认停止").click();
  await expect(panel.getByRole("alert")).toContainText("结果待核实");
  await expect(button("停止")).toBeDisabled();
  expect(commands).toEqual([
    { action: "list", id: guest.id },
    { action: "logs", id: guest.id, port: 5187 },
    { action: "stop", id: guest.id, port: 5187, revision },
  ]);
  await button("刷新服务列表").click();
  await expect(button("停止")).toBeEnabled();
});
