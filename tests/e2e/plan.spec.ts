import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

for (const width of [1280, 375]) {
  test(`updates the reported plan in place and preserves incomplete items at ${width}px`, async ({
    page,
  }, testInfo) => {
    const sessionId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const started = Date.now() - 20000;
    const plan = [
      { title: "读取订单明细", status: "completed" },
      { title: "校验金额和日期", status: "in_progress" },
      { title: "汇总各月销售额", status: "pending" },
      { title: "生成看板并验证", status: "pending" },
    ];
    const steps = [
      {
        id: crypto.randomUUID(),
        tool: "bash",
        status: "running",
        started,
        planItem: plan[1].title,
        command: "python3 validate.py",
      },
    ];
    const draft = {
      id,
      sessionId,
      started,
      status: "RUNNING",
      sequence: 3,
      finished: null,
      text: "分析本季度订单并生成交互看板",
      answer: "",
      steps,
      plan,
    };
    const revised = [
      plan[0],
      { ...plan[1], status: "completed" },
      { ...plan[2], status: "in_progress" },
      plan[3],
    ];
    const end = {
      ...draft,
      plan: revised,
      steps: [{ ...steps[0], status: "success", exitCode: 0, finished: started + 10000 }],
      status: "CANCELLED",
      finished: Date.now(),
      sequence: 5,
    };
    const previous = {
      ...draft,
      id: crypto.randomUUID(),
      sequence: 1,
      steps: [],
      plan: undefined,
      status: "SUCCEEDED",
      finished: started,
      text: "你好",
      answer: "你好！",
    };
    let ended = false;
    await page.setViewportSize({ width, height: 860 });
    await page.route("**/v1/sessions", (route) =>
      route.fulfill({ json: [{ id: sessionId, title: "订单分析", target: null }] }),
    );
    await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
      route.fulfill({ json: [previous, ended ? end : draft] }),
    );
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/v1/runs/${id}/events?after=3`, async (route) => {
      await gate;
      const update = { type: "plan.updated", plan: revised, runId: id, sequence: 4 };
      const finish = { type: "run.finished", run: end, runId: id, sequence: 5 };
      await route.fulfill({
        contentType: "text/event-stream",
        body: `id: 4\ndata: ${JSON.stringify(update)}\n\nid: 5\ndata: ${JSON.stringify(finish)}\n\n`,
      });
    });
    const panel = page.getByRole("region", { name: "任务计划" });
    try {
      await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
      await expect(panel).toHaveCount(1);
      await expect(panel).toContainText("已完成 1/4");
      await expect(panel.getByText("进行中")).toBeVisible();
      await page.locator(".bash-step summary").click();
      await expect(page.getByText("计划 · 校验金额和日期")).toBeVisible();
      await page
        .locator(".assistant")
        .last()
        .screenshot({ path: testInfo.outputPath("plan.png") });
      await panel.getByRole("button").click();
      await expect(panel).toContainText("进行中 · 校验金额和日期");
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    } finally {
      ended = true;
      release();
    }
    await expect(panel).toContainText("已完成 2/4");
    await expect(panel.getByText("未完成 · 汇总各月销售额")).toBeVisible();
    await page.reload();
    await expect(panel.getByText("未完成", { exact: true })).toBeVisible();
    await expect(panel.locator(".spin")).toHaveCount(0);
    await page.locator(".bash-step summary").click();
    await expect(page.getByText("计划 · 校验金额和日期")).toBeVisible();
  });
}

test("long completed plans start collapsed and render titles as text", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const plan = Array.from({ length: 10 }, (_, i) => ({
    title: `任务 ${i + 1} <img src=x>`,
    status: "completed",
  }));
  const run = {
    id: crypto.randomUUID(),
    sessionId,
    plan,
    sequence: 3,
    status: "SUCCEEDED",
    started: 1,
    finished: 2,
    text: "整理数据",
    answer: "已整理",
  };
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "整理", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) => route.fulfill({ json: [run] }));
  await page.goto(`/c/${sessionId}`);
  const panel = page.getByRole("region", { name: "任务计划" });
  const header = panel.getByRole("button", { name: /任务计划/ });
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await header.click();
  await expect(panel.getByRole("listitem")).toHaveCount(5);
  await panel.getByText("查看全部 10 项").click();
  await expect(panel.getByRole("listitem")).toHaveCount(10);
  await expect(panel.getByText("任务 1 <img src=x>")).toBeVisible();
  await expect(panel.locator("img")).toHaveCount(0);
});
