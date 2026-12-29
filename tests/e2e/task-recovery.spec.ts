import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("requires explicit confirmation before continuing unfinished task work", async ({ page }) => {
  const id = crypto.randomUUID();
  const attempt = {
    id: crypto.randomUUID(),
    started: Date.now(),
    status: "INTERRUPTED",
    stage: 1,
    scheduled: false,
    verification: null,
    instruction: "核对金额",
    decision: null,
    note: null,
    reviewedAt: null,
  };
  const task = {
    id,
    sessionId: crypto.randomUUID(),
    workspaceId: null,
    revision: 1,
    stage: 1,
    dueAt: null,
    dispatchError: null,
    prerequisites: [],
    status: "BLOCKED",
    updated: "today",
    count: 1,
    cancellation: null,
    outputs: [],
    advice: [],
    budget: { tokens: 0, amount: 0, reason: null },
    attempts: [attempt],
    spec: {
      goal: "核对订单",
      criteria: "金额完整",
      inputVersion: "v1",
      deliverable: "报告",
      stages: [attempt.instruction],
    },
  };
  const actions: unknown[] = [];
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/tasks") return route.fulfill({ json: { items: [task], more: false } });
    if (path === `/v1/tasks/${id}`) return route.fulfill({ json: task });
    if (path === `/v1/runs/${attempt.id}`)
      return route.fulfill({
        json: {
          ...attempt,
          sessionId: task.sessionId,
          text: "核对",
          answer: "草稿",
          failure: "idle_timeout",
          finished: Date.now(),
          sequence: 1,
          steps: [{ id: crypto.randomUUID(), tool: "bash", status: "running" }],
        },
      });
    if (path === `/v1/tasks/${id}/actions`) {
      actions.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { code: "SANDBOX_UNCONFIRMED" } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await dialog.getByText("核对订单", { exact: true }).click();
  await expect(dialog.getByText(/长时间未收到/)).toBeVisible();
  await expect(dialog.getByText(/1 结果未确认/)).toBeVisible();
  await expect(button("按新指令执行")).toBeDisabled();
  await button("起草恢复指令").click();
  await expect(button("取消业务任务")).toHaveCount(0);
  await button("放弃恢复草稿").click();
  await button("起草恢复指令").click();
  const draft = dialog.getByRole("textbox", { name: "恢复指令", exact: true });
  await draft.clear();
  await expect(button("确认恢复执行")).toBeDisabled();
  await draft.fill("只检查剩余订单");
  expect(actions).toHaveLength(0);
  await button("确认恢复执行").click();
  await expect(dialog.getByText(/上次沙箱操作尚未确认/)).toBeVisible();
  expect(actions).toEqual([
    {
      action: "run",
      revision: 1,
      continueFrom: attempt.id,
      instruction: "只检查剩余订单",
      ref: null,
    },
  ]);
});
