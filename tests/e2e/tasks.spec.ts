import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("lists owned tasks, reconciles a lost cancellation and opens a verified run", async ({
  page,
}) => {
  const make = (text: string, status: string) => ({
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    title: `${text} 会话`,
    text,
    status,
    started: Date.now(),
    finished: status === "RUNNING" ? null : Date.now(),
    steps: 1,
    sequence: 1,
    dispatched: status !== "RUNNING",
  });
  const live = make("待处理", "RUNNING"),
    done = make("检查应用", "SUCCEEDED");
  const detail = {
    ...done,
    answer: "已输出",
    steps: [
      {
        id: crypto.randomUUID(),
        tool: "bash",
        command: "pnpm test",
        exitCode: 0,
        status: "success",
      },
    ],
  };
  let cancellations = 0,
    first = true;
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    const { pathname: path } = url;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [live, done].map(({ sessionId: id, title }) => ({ id, title, target: null })),
      });
    if (path === "/v1/tasks") {
      if (first) {
        first = false;
        return route.abort();
      }
      const scope = url.searchParams.get("scope");
      const items = [live, done].filter(
        (item) => scope === "all" || (scope === "active") === (item.status === "RUNNING"),
      );
      return route.fulfill({ json: { items, more: false } });
    }
    if (path === `/v1/runs/${live.id}/cancel`) {
      cancellations++;
      live.status = "CANCELLED";
      live.finished = Date.now();
      return route.abort();
    }
    if (path === `/v1/runs/${done.id}`) return route.fulfill({ json: detail });
    if (path === `/v1/sessions/${done.sessionId}/runs`) return route.fulfill({ json: [detail] });
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  await expect(dialog.getByRole("alert")).toContainText("读取任务失败");
  await dialog.getByRole("button", { name: "刷新任务" }).click();
  await expect(dialog.getByText("排队中")).toBeVisible();
  await dialog.getByText("取消任务").click();
  await expect(dialog.getByText("已取消")).toBeVisible();
  expect(cancellations).toBe(1);
  await dialog.getByText("进行中").click();
  await expect(dialog.getByText("暂无符合条件的任务")).toBeVisible();
  await dialog.getByText("已结束").click();
  await page.setViewportSize({ width: 375, height: 800 });
  const card = dialog.getByRole("article").filter({ hasText: "检查应用" });
  await card.getByText("任务详情").click();
  await card.getByText(/交付验证/).click();
  await expect(card.getByText(/命令成功/)).toBeVisible();
  await card.getByText("打开会话").click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(done.sessionId));
});
