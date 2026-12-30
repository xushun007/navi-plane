import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("a project is optional on new chats and tasks, and fixed by an existing session", async ({
  page,
}) => {
  const id = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const target = { ref: "f".repeat(64), model: "fixture" };
  const projects: object[] = [];
  const tasks: object[] = [];
  const messages: object[] = [];
  const run = {
    id: crypto.randomUUID(),
    sessionId,
    status: "SUCCEEDED",
    started: Date.now(),
    finished: Date.now(),
    sequence: 1,
    steps: [],
    text: "分析",
    answer: "已完成",
  };
  await page.route("**/v1/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (data: unknown) => route.fulfill({ json: data });
    if (path === "/v1/me") return json({ tenantId: "local", ownerId: "local" });
    if (path === "/v1/capabilities") return json({ target });
    if (path === "/v1/sessions")
      return json(messages.length ? [{ id: sessionId, title: "分析", target, projectId: id }] : []);
    if (path === "/v1/projects" && req.method() === "GET") return json(projects);
    if (
      (path === "/v1/projects" && req.method() === "POST" && req.headers()["idempotency-key"]) ||
      (path === `/v1/projects/${id}` && req.method() === "PUT")
    ) {
      projects[0] = { id, ...req.postDataJSON() };
      return json(projects[0]);
    }
    if (path === "/v1/runs") {
      messages.push(req.postDataJSON());
      return json(run);
    }
    if (path === `/v1/sessions/${sessionId}/runs`) return json([run]);
    if (path === "/v1/tasks") {
      if (req.method() === "GET") return json({ items: [], more: false });
      tasks.push(req.postDataJSON());
      return route.fulfill({ status: 400 });
    }
    return route.abort();
  });
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("选择项目").click();
  await button("新建项目").click();
  await page.getByLabel("项目名称").fill("数据平台");
  await page.getByLabel("项目说明").fill("分析月度订单");
  await page.getByLabel("代码仓库").fill("https://example.com/orders?secret=private");
  await button("创建并选择").click();
  await expect(page.getByRole("alert")).toContainText("HTTPS");
  expect(projects).toHaveLength(0);
  await page.getByLabel("代码仓库").fill("https://example.com/orders");
  await button("创建并选择").click();
  await expect(button("项目 · 数据平台")).toBeVisible();
  expect(projects).toEqual([
    {
      id,
      name: "数据平台",
      description: "分析月度订单",
      resources: [{ kind: "repository", url: "https://example.com/orders" }],
    },
  ]);
  expect(messages).toHaveLength(0);
  await expect(button("发送")).toBeInViewport();
  await button("项目 · 数据平台").click();
  await button("不关联项目").click();
  await button("选择项目").click();
  await button("数据平台").click();
  await page.getByLabel("输入消息").fill("分析");
  await button("发送").click();
  await expect(page).toHaveURL(`/c/${sessionId}`);
  expect(messages).toEqual([expect.objectContaining({ projectId: id })]);
  await button("项目 · 数据平台").click();
  await page.getByLabel("项目名称").fill("订单平台");
  await button("保存项目").click();
  await expect(button("项目 · 订单平台")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.reload();
  await button("任务中心").click();
  await button("新建任务").click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  for (const label of ["任务目标", "输入版本", "预期交付物", "验收标准"])
    await dialog.getByLabel(label, { exact: true }).fill("月度统计");
  await dialog.getByRole("button", { name: "选择项目" }).click();
  await button("订单平台").click();
  await button("保存任务").click();
  await expect.poll(() => tasks.length).toBe(1);
  expect(tasks[0]).toMatchObject({ projectId: id });
  await dialog.getByLabel("使用哪个会话").selectOption(sessionId);
  await expect(dialog.getByRole("button", { name: "项目 · 订单平台" })).toBeVisible();
  await button("保存任务").click();
  await expect.poll(() => tasks.length).toBe(2);
  expect(tasks[1]).toMatchObject({ sessionId });
  expect(tasks[1]).not.toHaveProperty("projectId");
});
