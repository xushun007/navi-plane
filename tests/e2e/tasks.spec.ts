import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("lists owned executions, reconciles a lost cancellation and opens a verified run", async ({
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
    if (path === "/v1/executions") {
      if (first) {
        first = false;
        return route.abort();
      }
      const scope = url.searchParams.get("scope");
      const items = [live, done].filter(
        (item) => scope === "all" || (scope === "active") === (item.status === "RUNNING"),
      );
      return route.fulfill({
        json: {
          items,
          more: false,
          resources: {
            active: 1,
            ownerLimit: 1,
            preparing: 0,
            queued: live.status === "RUNNING" ? 1 : 0,
            globalFull: false,
          },
        },
      });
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
  await page.getByRole("button", { name: "执行记录" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  await expect(dialog.getByRole("alert")).toContainText("读取执行记录失败");
  await dialog.getByRole("button", { name: "刷新执行记录" }).click();
  await expect(dialog.getByText("排队中")).toBeVisible();
  await expect(dialog.getByText(/我的并发 1 \/ 1/)).toBeVisible();
  await expect(dialog.getByText(/账号并发已满 · 已等/)).toBeVisible();
  await dialog.getByText("取消执行").click();
  await expect(dialog.getByRole("article").getByText("已取消")).toBeVisible();
  expect(cancellations).toBe(1);
  await dialog.getByRole("button", { name: "进行中", exact: true }).click();
  await expect(dialog.getByText("暂无符合条件的执行记录")).toBeVisible();
  await dialog.getByText("已结束").click();
  await page.setViewportSize({ width: 375, height: 800 });
  const card = dialog.getByRole("article").filter({ hasText: "检查应用" });
  await card.getByText("执行详情").click();
  await card.getByText(/交付验证/).click();
  await expect(card.getByText(/命令成功/)).toBeVisible();
  await card.getByText("打开会话").click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(done.sessionId));
});

test("creates an independent task, rejects the first attempt and accepts the second", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_TASK_DEMO !== "1", "Requires an isolated local Fake Harness database");
  test.setTimeout(60000);
  const capabilities = await request.get("/v1/capabilities");
  expect(capabilities.ok()).toBe(true);
  expect((await capabilities.json()).target).toBeNull();
  const goal = `验收 ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: "任务中心" }).click();
  await button("新建任务").click();
  for (const [label, value] of [
    ["任务目标", goal],
    ["输入版本", "revision-1"],
    ["预期交付物", "报告"],
    ["验收标准", "说明依据"],
  ]) {
    await dialog.getByRole("textbox", { name: label, exact: true }).fill(value);
  }
  await button("保存任务").click();
  await expect(dialog.getByText("待执行 · 0 次执行")).toBeVisible();
  await dialog.getByLabel("本轮指令或取消原因").fill("开始检查");
  await button("执行记录").click();
  await button("业务任务").click();
  await expect(dialog.getByLabel("本轮指令或取消原因")).toHaveValue("开始检查");
  const instruction = dialog.getByLabel("本轮指令或取消原因");
  await instruction.clear();
  await expect(button("取消业务任务")).toBeDisabled();
  await button("开始执行").click();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible({ timeout: 18000 });
  await expect(dialog.getByText("按任务说明执行。", { exact: true })).toBeVisible();
  await dialog.getByLabel("验收意见与证据").fill("请补充说明");
  await button("退回修改").click();
  await expect(dialog.getByText("已退回 · 1 次执行")).toBeVisible();
  await expect(instruction).toHaveValue("请补充说明");
  await expect(button("取消业务任务")).toBeDisabled();
  await instruction.fill("请补充说明".repeat(33));
  await expect(button("再次执行")).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("160");
  await instruction.clear();
  await expect(button("再次执行")).toBeDisabled();
  await instruction.fill("补充说明并列出依据");
  await button("再次执行").click();
  await expect(dialog.getByText("待验收 · 2 次执行")).toBeVisible({ timeout: 18000 });
  await page.reload();
  await page.getByRole("button", { name: "任务中心" }).click();
  await dialog.getByRole("article").filter({ hasText: goal }).getByRole("button").click();
  await expect(dialog.getByText("补充说明并列出依据", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/退回修改 · 请补充说明/)).toBeVisible();
  await dialog.getByLabel("验收意见与证据").fill("验收第二轮输出");
  await button("验收通过并交付").click();
  await expect(dialog.getByText("已交付 · 2 次执行")).toBeVisible();
  await expect(button("再次执行")).toHaveCount(0);
});

test("validates the budget and automatically starts the approved next stage", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_TASK_DEMO !== "1", "Requires isolated Fake Harness");
  test.setTimeout(60000);
  expect((await (await request.get("/v1/capabilities")).json()).target).toBeNull();
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await button("新建任务").click();
  for (const label of ["任务目标", "输入版本", "预期交付物", "验收标准"])
    await dialog.getByLabel(label, { exact: true }).fill(label);
  await dialog.getByText("阶段、调度与验收（可选）").click();
  await dialog.getByLabel(/阶段指令/).fill("整理输入\n完成交付");
  const limit = dialog.getByLabel("最多执行次数");
  await limit.fill("1");
  await button("保存任务").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await limit.fill("2");
  await button("保存任务").click();
  const progress = dialog.getByRole("region", { name: "阶段进度" });
  await expect(progress.getByRole("progressbar")).toHaveAttribute("value", "0");
  await button("开始执行").click();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible({ timeout: 18000 });
  await dialog.getByLabel("验收意见与证据").fill("输入已核对");
  await button("通过并启动下一阶段").click();
  await expect(dialog.getByText("待验收 · 2 次执行")).toBeVisible({ timeout: 18000 });
  await expect(dialog.getByText("阶段 2 · 自动调度")).toBeVisible();
  await expect(progress.getByRole("progressbar")).toHaveAttribute("value", "1");
  await expect(progress.getByText("已验收 · 第 1 轮")).toBeVisible();
  await expect(progress.getByRole("listitem").last()).toHaveAttribute("aria-current", "step");
  await expect(progress.getByRole("status")).toHaveCount(0);
  await dialog.getByLabel("验收意见与证据").fill("需修改");
  await button("退回修改").click();
  await expect(dialog.getByText("已退回 · 2 次执行")).toBeVisible();
  await expect(button("再次执行")).toHaveCount(0);
  await expect(progress.getByRole("progressbar")).toHaveAttribute("value", "1");
  await expect(progress.getByText("已退回 · 第 2 轮")).toBeVisible();
  await expect(progress.getByRole("status")).toContainText("还需至少 1 次执行，剩余 0 次");
});

test("builds a staged plan and gates admission on another business task", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_TASK_DEMO !== "1", "Requires isolated Fake Harness");
  expect((await (await request.get("/v1/capabilities")).json()).target).toBeNull();
  const response = await request.post("/v1/tasks", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { goal: "前置审批", inputVersion: "r1", deliverable: "资料", criteria: "确认" },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await button("新建任务").click();
  for (const label of ["任务目标", "输入版本", "预期交付物", "验收标准"])
    await dialog.getByLabel(label, { exact: true }).fill(label);
  await dialog.getByText("阶段、调度与验收（可选）").click();
  await button("按准备、执行、验收拆分").click();
  await dialog.getByLabel(/前置任务 ID/).fill(id);
  await dialog.getByLabel("累计 Token 阈值").fill("12000");
  await dialog.getByLabel("累计费用阈值").fill("0.5");
  await button("保存任务").click();
  await expect(dialog.getByText("等待前置任务 · 0 次执行")).toBeVisible();
  await expect(dialog.getByText("阶段 1 / 3", { exact: false })).toBeVisible();
  await expect(dialog.getByText("已报告费用 · 0 / 0.5 USD")).toBeVisible();
  await expect(button("开始执行")).toHaveCount(0);
  await button("前置 · 前置审批 · 等待交付").click();
  await dialog.getByText("任务标识").click();
  await expect(dialog.getByText(`任务 ID · ${id}`)).toBeVisible();
});

test("plans, edits and assesses in isolated SDK sessions without automatic acceptance", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_ADVICE_DEMO !== "1", "Requires isolated task-advice Messages fixture");
  test.setTimeout(90000);
  const caps = await (await request.get("/v1/capabilities")).json();
  expect(caps.agents[0].agent.id).toBe("advisor-test");
  expect(caps.target.model).toBe("deepseek-flash");
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await button("新建任务").click();
  for (const [label, value] of [
    ["任务目标", "advice-regression"],
    ["输入版本", "v1"],
    ["预期交付物", "报告"],
    ["验收标准", "核对数据"],
  ])
    await dialog.getByLabel(label, { exact: true }).fill(value);
  await button("保存任务").click();
  const consult = async (title: string, action: string) => {
    await dialog.getByText(title, { exact: true }).click();
    await dialog.getByLabel("选择顾问").selectOption(caps.agents[0].ref);
    await button(action).click();
  };
  await consult("模型规划", "生成剩余计划");
  const proposal = dialog.getByLabel(/调整剩余步骤/);
  await expect(proposal).toHaveValue("核对数据并交付", { timeout: 25000 });
  await proposal.fill("核对数据并给出依据");
  await button("确认采用计划").click();
  await expect(dialog.getByText("核对数据并给出依据", { exact: true })).toBeVisible();
  await button("开始执行").click();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible({ timeout: 25000 });
  await dialog.getByText("独立评审", { exact: true }).click();
  await dialog.getByLabel("选择顾问").selectOption(caps.agents[0].ref);
  const output = dialog.getByRole("checkbox", { name: /report\.md/ });
  await expect(output).not.toBeChecked();
  await button("评审本轮交付").click();
  await expect(dialog.getByText(/模型评分 25\/100/)).toBeVisible({ timeout: 25000 });
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible();
  await expect(dialog.getByText(/缺口与建议 · 缺少数据/)).toBeVisible();
  await dialog.getByText("独立评审", { exact: true }).click();
  await dialog.getByLabel("选择顾问").selectOption(caps.agents[0].ref);
  await output.check();
  await button("发送 1 份正文并评审").click();
  await expect(dialog.getByText(/依据 · report.md 内含 sample-evidence-427/)).toBeVisible({
    timeout: 25000,
  });
  await expect(dialog.getByText(/评审附件 · report.md · SHA-256/)).toBeVisible();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible();
});

test("shows a skipped automatic check separately from manual acceptance", async ({ page }) => {
  const at = "2026-12-29T01:00:00Z";
  const task = {
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    workspaceId: null,
    spec: {
      goal: "审核报告",
      criteria: "内容正确",
      inputVersion: "v1",
      deliverable: "报告",
      autoAccept: { name: "report.md", sha256: "a".repeat(64) },
    },
    revision: 3,
    stage: 1,
    dueAt: null,
    dispatchError: null,
    prerequisites: [],
    status: "DELIVERED",
    updated: at,
    count: 1,
    cancellation: null,
    outputs: [],
    advice: [],
    budget: { tokens: 0, amount: 0, reason: null },
    attempts: [
      {
        id: crypto.randomUUID(),
        started: Date.parse(at) - 1000,
        status: "SUCCEEDED",
        stage: 1,
        scheduled: false,
        verification: null,
        verificationSkipped: { reason: "OWNER_DISABLED", at },
        instruction: "核对",
        decision: "accept",
        note: "已人工核对",
        reviewedAt: "2026-12-29T02:00:00Z",
      },
    ],
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/tasks") return route.fulfill({ json: { items: [task], more: false } });
    if (path === `/v1/tasks/${task.id}`) return route.fulfill({ json: task });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  await dialog.getByLabel("筛选任务状态").selectOption("REVIEW");
  await expect(dialog.getByText("本页没有匹配的任务")).toBeVisible();
  await dialog.getByText("清除筛选").click();
  await dialog.getByLabel("搜索任务").fill("审核");
  await dialog.getByRole("button", { name: /审核报告/ }).click();
  await expect(dialog.getByText(/自动验收已跳过 · 当时账号已停用/)).toBeVisible();
  await expect(dialog.getByText(/验收通过 · 已人工核对/)).toBeVisible();
  await expect(dialog.getByText(/自动验收未匹配/)).toHaveCount(0);
});

test("compares verified task versions only on demand and keeps historical downloads scoped", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const texts = ["final\n", "draft\n", "older\n"];
  const files = texts.map((body) => ({
    id: crypto.randomUUID(),
    kind: "output",
    name: "report.md",
    bytes: body.length,
    sha256: createHash("sha256").update(body).digest("hex"),
  }));
  const attempts = files.map((file, i) => ({
    id: crypto.randomUUID(),
    started: Date.now() - i,
    status: "SUCCEEDED",
    stage: 1,
    scheduled: false,
    verification: null,
    instruction: "统计",
    decision: i ? "reject" : "accept",
    note: "核对",
    reviewedAt: null,
    outputs: [file],
  }));
  const extra = { ...files[0], id: crypto.randomUUID(), name: "README.md" };
  files.push(extra);
  texts.push(texts[0]);
  attempts[0].outputs.push(extra);
  const task = {
    id: crypto.randomUUID(),
    spec: { goal: "比较三轮", inputVersion: "v1", deliverable: "报告", criteria: "有统计" },
    sessionId,
    workspaceId: null,
    revision: 6,
    stage: 1,
    dueAt: null,
    dispatchError: null,
    prerequisites: [],
    status: "DELIVERED",
    updated: "today",
    count: 3,
    cancellation: null,
    budget: { tokens: 0, amount: 0, reason: null },
    outputs: attempts[0].outputs,
    advice: [],
    attempts,
  };
  const requests: string[] = [];
  let corrupt = false;
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: "汇总", target: null }] });
    if (path === `/v1/sessions/${sessionId}/runs`) {
      const history = [...attempts]
        .reverse()
        .map((a) => a.id)
        .concat(crypto.randomUUID());
      return route.fulfill({
        json: history.map((id, i) => ({
          id,
          sessionId,
          text: `第 ${i + 1} 条消息`,
          status: "SUCCEEDED",
          started: Date.now() + i,
          finished: Date.now() + i,
          steps: [],
          sequence: 1,
          dispatched: true,
          answer: i === 2 ? "验收结果 232 元" : "其他轮次内容\n\n".repeat(25),
        })),
      });
    }
    if (path === "/v1/tasks") return route.fulfill({ json: { items: [task], more: false } });
    if (path === `/v1/tasks/${task.id}`) return route.fulfill({ json: task });
    const index = files.findIndex((f) => path === `/v1/sessions/${sessionId}/files/${f.id}`);
    if (index >= 0) {
      requests.push(path);
      return route.fulfill({ body: index === 2 || corrupt ? "tampered" : texts[index] });
    }
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  await page.getByText("比较三轮", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  await expect(dialog.getByRole("link", { name: /下载第 1 轮/ })).toHaveAttribute(
    "href",
    `/v1/sessions/${sessionId}/files/${files[2].id}`,
  );
  await expect(
    dialog.getByRole("link", { name: /下载第 3 轮 · report.md 最终交付/ }),
  ).toHaveAttribute("href", `/v1/sessions/${sessionId}/files/${files[0].id}`);
  await expect(dialog.getByRole("link", { name: /下载第 2 轮 · report.md 已退回/ })).toBeVisible();
  expect(requests).toHaveLength(0);
  await dialog.getByText("对比版本").click();
  const diff = dialog.getByRole("region", { name: "逐行差异" });
  await expect(diff).toContainText("− draft");
  await expect(diff).toContainText("+ final");
  await dialog.getByLabel("基准文件").selectOption(files[0].id);
  await expect(dialog.getByText(/SHA-256 一致/)).toBeVisible();
  expect(requests).toHaveLength(2);
  await dialog.getByLabel("基准文件").selectOption(files[2].id);
  await expect(dialog.getByText(/无法校验/)).toBeVisible();
  await expect(diff).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "下载第 3 轮 ZIP" }).click(),
  ]);
  const zip = unzipSync(await readFile(await download.path()));
  expect(Object.keys(zip).sort()).toEqual(["README.md", "report.md"]);
  expect(strFromU8(zip["report.md"])).toBe(texts[0]);
  expect(strFromU8(zip["README.md"])).toBe(texts[3]);
  corrupt = true;
  await dialog.getByRole("button", { name: "下载第 3 轮 ZIP" }).click();
  await expect(dialog.getByText(/无法打包/)).toBeVisible();
  await dialog.getByRole("button", { name: "打开会话" }).click();
  await expect(page.getByText("验收结果 232 元")).toBeInViewport();
  await expect(page.getByText("最终交付", { exact: true })).toBeInViewport();
  await expect(page.getByText("第 4 条消息")).toBeVisible();

  // A previous stage's accepted file must never stand in for a text-only final answer.
  Object.assign(task.spec, { stages: ["整理", "交付"] });
  task.stage = attempts[0].stage = 2;
  attempts[0].outputs.length = 0;
  attempts[1].decision = "accept";
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "切换侧栏" }).click();
  await page.getByRole("button", { name: "任务中心" }).click();
  await dialog.getByText("比较三轮", { exact: true }).click();
  await expect(dialog.getByText(/最终交付无附件/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: /阶段通过/ })).toHaveCount(1);
  await expect(dialog.getByRole("link", { name: /最终交付/ })).toHaveCount(0);
  await page.locator(".viewport").evaluate((el) => {
    el.scrollTop = 0;
  });
  await dialog.getByRole("button", { name: "打开会话" }).click();
  await expect(page.getByText("验收结果 232 元")).toBeInViewport();
});

test("requires explicit file verification and stops after the authorized correction", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_TASK_DEMO !== "1", "Requires isolated Fake Harness");
  test.setTimeout(60000);
  expect((await (await request.get("/v1/capabilities")).json()).target).toBeNull();
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const click = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  await click("新建任务");
  for (const label of ["任务目标", "输入版本", "预期交付物", "验收标准"])
    await dialog.getByLabel(label, { exact: true }).fill(label);
  await dialog.getByText("阶段、调度与验收（可选）").click();
  const corrections = dialog.getByLabel("文件验收不匹配时自动纠错");
  await expect(corrections).toHaveValue("");
  await corrections.selectOption("1");
  await click("保存任务");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByLabel("自动验收文件名").fill("report.md");
  await dialog.getByLabel("预期 SHA-256").fill("d".repeat(64));
  await click("保存任务");
  await dialog.getByLabel("本轮指令或取消原因").fill("按要求交付");
  await click("开始执行");
  await expect(dialog.getByText("待验收 · 2 次执行")).toBeVisible({ timeout: 35000 });
  await expect(dialog.getByText("自动纠错 · 已用 1 / 1 次")).toBeVisible();
  await expect(dialog.getByText("自动纠错 · 针对第 1 次执行")).toBeVisible();
  await expect(dialog.getByText("自动验收未匹配，请人工核对交付物。")).toBeVisible();
});

test("splits a task and navigates its independent child without creating a run", async ({
  page,
  request,
}) => {
  test.skip(process.env.NAVI_TASK_DEMO !== "1", "Requires an isolated local database");
  const goal = `拆分验收 ${crypto.randomUUID().slice(0, 8)}`;
  const created = await request.post("/v1/tasks", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { goal, inputVersion: "release-2", criteria: "核对", deliverable: "报告" },
  });
  expect(created.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "切换侧栏" }).click();
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  await dialog.getByText(goal, { exact: true }).click();
  await dialog.getByRole("button", { name: "拆分子任务" }).click();
  await expect(dialog.getByLabel("输入版本")).toHaveValue("release-2");
  await dialog.getByLabel("任务目标").fill("核验成本");
  await dialog.getByLabel("预期交付物").fill("清单");
  await dialog.getByLabel("验收标准").fill("附证据");
  await dialog.getByRole("button", { name: "保存任务" }).click();
  await dialog.getByRole("button", { name: /父任务/ }).click();
  await dialog.getByRole("button", { name: /核验成本.*未交付/ }).click();
  await expect(dialog.getByText("待执行 · 0 次执行")).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("pins a registered task agent, changes it before execution and records its runtime", async ({
  page,
  request,
}) => {
  test.skip(
    process.env.NAVI_ASSIGNMENT_DEMO !== "1",
    "Requires two isolated registered test agents",
  );
  test.setTimeout(60000);
  const caps = await (await request.get("/v1/capabilities")).json();
  const [first, second] = caps.agents;
  expect(first.agent.id).toBe("advisor-test");
  expect(second.agent.id).toBe("writer-test");
  await page.goto("/");
  await page.getByRole("button", { name: "任务中心" }).click();
  const dialog = page.getByRole("dialog", { name: "任务中心" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  await button("新建任务").click();
  for (const [name, value] of [
    ["任务目标", "指派核验"],
    ["输入版本", "V1"],
    ["预期交付物", "清单"],
    ["验收标准", "有据可查"],
  ])
    await dialog.getByLabel(name, { exact: true }).fill(value);
  const agent = dialog.getByLabel("执行智能体");
  await agent.selectOption(first.ref);
  await button("保存任务").click();
  await expect(dialog.getByText("待执行 · 0 次执行")).toBeVisible();
  await agent.selectOption(second.ref);
  await dialog.getByLabel("本轮指令或取消原因").fill("核验");
  await expect(button("开始执行")).toBeDisabled();
  await button("确认改派").click();
  await expect(
    dialog.getByText(new RegExp(`首次执行将创建新会话 · ${second.agent.name}`)),
  ).toBeVisible();
  await expect(dialog.getByLabel("本轮指令或取消原因")).toHaveValue("核验");
  await button("开始执行").click();
  await expect(dialog.getByText("待验收 · 1 次执行")).toBeVisible({ timeout: 22000 });
  await expect(agent).toHaveCount(0);
  await dialog.getByText("指派记录").click();
  await expect(dialog.getByText(new RegExp(first.ref.slice(0, 8)))).toBeVisible();
  await dialog.getByText("执行标识").click();
  await expect(dialog.getByText(/运行实例 · /)).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`keeps task save visible with a registered agent at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const agent = {
      ref: "c".repeat(64),
      model: "fixture",
      agent: { id: "report", name: "报告助手", description: "", tools: [] },
    };
    await page.route("**/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const json =
        path === "/v1/me"
          ? { tenantId: "local", ownerId: "local" }
          : path === "/v1/capabilities"
            ? { target: null, agents: [agent] }
            : path === "/v1/tasks"
              ? { items: [], more: false }
              : [];
      return route.fulfill({ json });
    });
    await page.goto("/");
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    if (width === 390) await click("切换侧栏");
    await click("任务中心");
    await click("新建任务");
    const dialog = page.getByRole("dialog", { name: "任务中心" });
    const save = dialog.getByRole("button", { name: "保存任务" });
    await expect(dialog.getByLabel("执行智能体")).toBeVisible();
    await expect(save).toBeInViewport({ ratio: 1 });
    await dialog.getByText("阶段、调度与验收（可选）").click();
    await expect(save).toBeInViewport({ ratio: 1 });
    for (const label of ["任务目标", "输入版本", "预期交付物", "验收标准"])
      await dialog.getByLabel(label, { exact: true }).fill(label);
    const last = dialog.getByLabel("文件验收不匹配时自动纠错");
    await last.selectOption("1");
    await save.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
  });
}
