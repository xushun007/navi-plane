import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function task(page: Page, sdk: boolean | string = true, approvalId?: string) {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const target = sdk
    ? {
        model: "demo-test",
        ref: "a".repeat(64),
        harness: typeof sdk === "string" ? sdk : undefined,
      }
    : null;
  const run = {
    id,
    sessionId,
    steps: approvalId
      ? [
          {
            id: approvalId,
            tool: "mcp",
            name: "sample.lookup",
            status: "running",
            approval: { status: "pending", fields: ["term"] },
          },
        ]
      : [],
    started: Date.now(),
    status: "RUNNING",
    finished: null,
    text: "整理数据",
    sequence: 1,
    answer: "",
  };
  const posts: { id: string; text: string }[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finish = () => ({
    ...run,
    sequence: 3,
    status: "SUCCEEDED",
    answer: "完成",
    finished: Date.now(),
    steering: [
      { ...posts[0], created: Date.now(), status: "applied" },
      { id: crypto.randomUUID(), created: Date.now(), text: "最后再补摘要", status: "accepted" },
    ],
  });
  let ended = false;
  const unexpected: string[] = [];
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/projects" && req.method() === "GET") return route.fulfill({ json: [] });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: run.text, target }] });
    if (path === `/v1/sessions/${sessionId}/runs` && req.method() === "GET")
      return route.fulfill({ json: [ended ? finish() : run] });
    if (path === `/v1/runs/${id}/steer` && req.method() === "POST") {
      const body = req.postDataJSON();
      posts.push(body);
      if (posts.length === 1) return route.abort();
      if (body.text === "新的方向") return route.fulfill({ status: 409, json: { code: "CLOSED" } });
      return route.fulfill({ json: { ...body, created: Date.now(), status: "queued" } });
    }
    if (path === `/v1/runs/${id}/events`) {
      await gate;
      if (!posts.length) return route.abort();
      ended = true;
      const update = {
        type: "steering.updated",
        steering: [{ ...posts[0], created: Date.now(), status: "accepted" }],
        sequence: 2,
        runId: id,
      };
      const end = { type: "run.finished", run: finish(), sequence: 3, runId: id };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify(update)}\n\nid: 3\ndata: ${JSON.stringify(end)}\n\n`,
      });
    }
    unexpected.push(path);
    return route.abort();
  });
  await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
  return { posts, release, unexpected, id };
}

test("steers with a stable retry key, keeps stop separate and restores receipts", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { posts, release, unexpected } = await task(page);
  try {
    const input = page.getByRole("textbox", { name: "追加指令" });
    const submit = page.getByRole("button", { name: "追加指令" });
    await expect(submit).toBeDisabled();
    await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "添加附件" })).toHaveCount(0);
    await input.fill("先处理华东");
    await input.press("Shift+Enter");
    await input.pressSequentially("Q1");
    await input.press("Enter");
    await expect(page.getByText(/未收到追加确认/)).toBeVisible();
    await expect(input).toHaveValue("先处理华东\nQ1");
    expect(posts).toHaveLength(1);
    await submit.click();
    await expect(input).toHaveValue("");
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({ id: expect.any(String), text: "先处理华东\nQ1" });
    expect(posts[0]).toEqual(posts[1]);
    await expect(page.getByText("平台已排队")).toBeVisible();
    await page.locator(".dock").screenshot({ path: testInfo.outputPath("steer-dock.png") });
    expect(await page.locator(".toolbar").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  } finally {
    release();
  }
  await expect(page.getByText("已纳入模型上下文")).toBeVisible();
  await page.reload();
  await expect(page.getByText("本轮已结束，未确认采用")).toBeVisible();
  await page.getByRole("button", { name: "填入输入框" }).click();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("最后再补摘要");
  expect(unexpected).toEqual([]);
});

test("a closed run retains the unsent draft", async ({ page }) => {
  const { posts, release, unexpected } = await task(page);
  try {
    const input = page.getByRole("textbox", { name: "追加指令" });
    await input.fill("新的方向");
    await input.press("Enter");
    await expect(page.getByText(/未收到追加确认/)).toBeVisible();
    await input.press("Enter");
    await expect(page.getByText(/本轮未确认追加/)).toBeVisible();
    await expect(input).toHaveValue("新的方向");
    expect(posts).toHaveLength(2);
    expect(unexpected).toEqual([]);
  } finally {
    release();
  }
});

for (const harness of ["Codex App Server", "Unknown engine"]) {
  test(`gates steering and engine information for ${harness}`, async ({ page }) => {
    const { release } = await task(page, harness);
    try {
      await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
      const steer = page.getByRole("button", { name: "追加指令" });
      await page.getByRole("button", { name: "执行详情" }).click();
      const details = page.getByRole("region", { name: "绑定能力" });
      if (harness === "Codex App Server") {
        await expect(steer).toBeVisible();
        await expect(details).toContainText("追加指令 · 历史补入 · 思考状态 · 用量统计");
      } else {
        await expect(steer).toHaveCount(0);
        await expect(details).not.toContainText("引擎支持");
      }
      await expect(details).not.toContainText("原生续接");
    } finally {
      release();
    }
  });
}

test("the demo harness has no live steering action", async ({ page }) => {
  const { release } = await task(page, false);
  try {
    await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "追加指令" })).toHaveCount(0);
  } finally {
    release();
  }
});

for (const allow of [true, false]) {
  test(`restores a pending MCP decision and sends only one answer (allow=${allow})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const stepId = crypto.randomUUID();
    const { id, release } = await task(page, true, stepId);
    try {
      const card = page.getByRole("region", { name: "工具调用确认" });
      await expect(card).toContainText("sample.lookup");
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(card).toContainText("term");
      const sent: unknown[] = [];
      await page.route(`**/v1/runs/${id}/approval`, (route) => {
        sent.push(route.request().postDataJSON());
        return route.fulfill({ status: 204 });
      });
      await card.getByRole("button", { name: allow ? "允许一次" : "拒绝" }).click();
      await expect(card).toContainText("等待执行实例确认");
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
      expect(sent).toEqual([{ id: stepId, allow }]);
    } finally {
      release();
    }
  });
}

for (const outcome of ["lost", "conflict", "unknown"] as const) {
  test(`reconciles a tool choice without repeating the POST (${outcome})`, async ({ page }) => {
    const stepId = crypto.randomUUID();
    const { id, release } = await task(page, true, stepId);
    try {
      const methods: string[] = [];
      await page.route(`**/v1/runs/${id}/approval**`, (route) => {
        const req = route.request();
        methods.push(req.method());
        if (req.method() === "POST")
          return outcome === "conflict" ? route.fulfill({ status: 409 }) : route.abort();
        expect(new URL(req.url()).pathname).toBe(`/v1/runs/${id}/approval/${stepId}`);
        if (outcome === "unknown") return route.fulfill({ status: 404 });
        return route.fulfill({
          json: {
            id: stepId,
            runId: id,
            allow: outcome === "lost",
            owner: { tenantId: "local", ownerId: "local" },
            runtimeId: crypto.randomUUID(),
            decidedAt: new Date().toISOString(),
          },
        });
      });
      const card = page.getByRole("region", { name: "工具调用确认" });
      await card.getByRole("button", { name: "允许一次" }).click();
      await expect(card).toContainText(
        outcome === "unknown"
          ? "提交结果未知"
          : outcome === "conflict"
            ? "已记录「拒绝」"
            : "已记录「允许一次」",
      );
      expect(methods).toEqual(["POST", "GET"]);
    } finally {
      release();
    }
  });
}
