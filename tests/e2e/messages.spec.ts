import { createServer, request } from "node:http";
import { expect, test } from "@playwright/test";

test.use({
  channel: "chrome",
  baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173",
  permissions: ["clipboard-read", "clipboard-write"],
});

const answer = [
  "第一行",
  "第二行",
  "",
  "**周末行程**",
  "- 湖边步道",
  "- 附近的博物馆",
  "",
  "| 地点 | 时间 |",
  "| --- | --- |",
  "| 博物馆 | 下午 |",
  "",
  "```ts",
  "const value = 42;",
  "```",
  "",
  "![外部图片](https://example.org/pixel)",
  "",
  ...Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 段，检验长内容的换行和滚动。\n`),
].join("\n");

for (const width of [1360, 390]) {
  test(`streamed thinking, Markdown and copy at ${width}px`, async ({ page }) => {
    const sessionId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const started = Date.now();
    const start = {
      id,
      sessionId,
      started,
      finished: null,
      status: "RUNNING",
      sequence: 1,
      text: "帮我做一个周末计划",
      answer: "",
      thinking: { durationMs: null, text: "测试用的公开说明" },
    };
    const end = {
      ...start,
      context: {
        source: "sdk+postgres",
        priorTurns: 8,
        missingTurns: 2,
        recoveredTurns: 2,
        omittedTurns: 0,
        truncatedAnswers: 0,
        transcriptMissing: false,
        lastInputTokens: 349,
        compaction: { trigger: "auto", before: 1600, after: 800 },
      },
      trace: { id: "a".repeat(32), project: "b".repeat(64) },
      usage: { input: 349, output: 578, read: 0, write: 0, cost: null },
      answer,
      sequence: 2,
      status: "SUCCEEDED",
      finished: started + 4200,
      thinking: { ...start.thinking, durationMs: 2300 },
    };
    let complete = false;
    await page.setViewportSize({ width, height: 780 });
    await page.route("**/v1/sessions", (route) =>
      route.fulfill({ json: [{ id: sessionId, title: "周末计划", target: null }] }),
    );
    await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
      route.fulfill({ json: [complete ? end : start] }),
    );
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.route(`**/v1/runs/${id}/events?after=1`, async (route) => {
      await waiting;
      await route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify({ type: "run.finished", runId: id, sequence: 2, run: end })}\n\n`,
      });
    });
    await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
    const phase = page.locator(".phase");
    await expect(phase).toHaveText("正在思考");
    await expect(page.getByRole("timer")).toHaveText(/已用 .*秒/);
    await expect(page.locator(".run-progress")).toContainText("尚未收到正文");
    await expect(page.locator(".thought-text")).toBeVisible();
    complete = true;
    finish();
    await expect(phase).toHaveText("已思考 2.3 秒");
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(page.locator(".thought-text")).toBeHidden();
    await phase.click();
    await expect(page.locator(".thought-text")).toHaveText(start.thinking.text);
    await phase.click();
    await page.reload();
    await expect(page.locator(".thought-text")).toBeHidden();
    await page.getByRole("button", { name: "927 tokens" }).click();
    await expect(page.locator(".usage")).toContainText("349");
    const md = page.locator(".markdown");
    await expect(md.locator("br")).toHaveCount(1);
    await expect(md.locator("strong")).toHaveText("周末行程");
    await expect(md.locator("li")).toHaveCount(2);
    await expect(md.locator("table tbody td")).toHaveCount(2);
    await expect(md.locator("img")).toHaveCount(0);
    await expect(md.locator("pre code")).toContainText("const value = 42;");
    await expect(md.locator("pre .tok-keyword")).toHaveText("const");
    await page.getByRole("button", { name: "复制代码" }).click();
    await expect(page.getByText("已复制", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "跳到最新消息" }).click();
    const copy = page.getByRole("button", { name: "复制回复" });
    await expect(copy).toBeInViewport();
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(answer);
    await page.locator('[aria-controls="execution-info"]').click();
    const context = page.getByRole("region", { name: "本轮上下文" });
    await expect(context).toContainText("历史 8 轮 · 补入 2 轮");
    await expect(context).toContainText("最近一次调用输入 349 tokens");
    await expect(context).toContainText("自动压缩前");
    await expect(page.getByRole("link", { name: /Langfuse/ })).toHaveAttribute(
      "href",
      `/v1/runs/${id}/trace`,
    );
    const input = page.getByRole("textbox", { name: "输入消息" });
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("2");
    await expect(input).toHaveValue("第一行\n2");
  });
}

test("resumes from the browser cursor and ignores duplicate deltas", async ({ page, baseURL }) => {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const initial = {
    sessionId,
    id,
    sequence: 0,
    started: Date.now(),
    finished: null,
    text: "测试续传",
    answer: "",
    status: "RUNNING",
  };
  const seen: (string | undefined)[] = [];
  const frame = (sequence: number, text: string) =>
    `id: ${sequence}\ndata: ${JSON.stringify({ type: "message.delta", runId: id, sequence, text })}\n\n`;
  const server = createServer((req, res) => {
    if (req.url === "/v1/sessions")
      return res.end(JSON.stringify([{ id: sessionId, title: "续传", target: null }]));
    if (req.url === `/v1/sessions/${sessionId}/runs`) return res.end(JSON.stringify([initial]));
    if (req.url === `/v1/runs/${id}/events?after=0`) {
      const cursor = req.headers["last-event-id"];
      seen.push(typeof cursor === "string" ? cursor : undefined);
      if (seen.length > 2) return res.writeHead(204).end();
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.end(
        seen.length === 1
          ? `retry: 150\n\n${frame(1, "第一段")}`
          : frame(1, "第一段") + frame(2, "第二段"),
      );
    }
    const upstream = request(new URL(req.url ?? "/", baseURL), (reply) => {
      res.writeHead(reply.statusCode ?? 500, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    upstream.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");
    await page.goto(`http://127.0.0.1:${address.port}/c/${sessionId}`);
    await expect(page.locator(".assistant .content")).toHaveText("第一段第二段");
    await expect.poll(() => seen.slice(0, 3)).toEqual([undefined, "1", "2"]);
    await expect(page.locator(".run-progress")).toContainText("等待重新连接");
    await expect(page.getByRole("timer")).toHaveCount(0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("shows the interruption reason and retained output after reload", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const started = Date.now() - 300000;
  const runs = ["idle_timeout", "total_timeout"].map((failure, index) => ({
    id: crypto.randomUUID(),
    sessionId,
    started: started + index,
    finished: Date.now(),
    sequence: 2,
    status: "INTERRUPTED",
    failure,
    text: "继续生成",
    answer: `保留的第${index + 1}段输出`,
  }));
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "执行中断", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) => route.fulfill({ json: runs }));
  await page.goto(`/c/${sessionId}`);
  await expect(page.getByText(/长时间未收到新的生成内容/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/本轮已达到配置的执行时限/)).toBeVisible();
  await expect(page.getByText("保留的第1段输出")).toBeVisible();
  await expect(page.getByText("保留的第2段输出")).toBeVisible();
  await expect(page.getByRole("textbox")).toBeEnabled();
});

test("shows Bash commands, output and exit status after reload", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const result = {
    id: crypto.randomUUID(),
    sessionId,
    started: 1000,
    finished: 2000,
    sequence: 4,
    status: "FAILED",
    failure: "turn_limit",
    text: "测试命令",
    answer: "",
    steps: [
      {
        id: crypto.randomUUID(),
        tool: "bash",
        command: "pwd",
        stdout: "/work",
        exitCode: 0,
        status: "success",
      },
      {
        id: crypto.randomUUID(),
        tool: "bash",
        command: "git status",
        stderr: "git: command not found",
        exitCode: 127,
        status: "failed",
      },
    ],
  };
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "Bash", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({ json: [result] }),
  );
  await page.goto(`/c/${sessionId}`);
  await expect(page.getByText("pwd", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("git status")).toBeVisible();
  await expect(page.getByText("已运行", { exact: true })).toBeVisible();
  await expect(page.getByText("退出码 0", { exact: true })).toBeHidden();
  await expect(page.getByText("退出码 127")).toBeVisible();
  await page.getByText("git status").click();
  await expect(page.getByText("git: command not found")).toBeVisible();
  await page.getByText("pwd", { exact: true }).click();
  const shell = page.locator(".bash-step").filter({ hasText: "pwd" });
  const copy = shell.getByRole("button", { name: "复制命令" });
  await page.mouse.move(0, 0);
  await expect(copy).toHaveCSS("opacity", "0");
  await shell.locator(".tool-command").hover();
  await expect(copy).toHaveCSS("opacity", "1");
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("pwd");
  await expect(page.getByText("/work", { exact: true })).toBeVisible();
  await expect(page.getByText(/已达到本轮模型调用/)).toBeVisible();
});

test("scrolls long tool previews and copies the original streams separately", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const command = `printf 'hello'\n${"echo test ".repeat(20)}`;
  const stdout = Array.from({ length: 80 }, (_, i) => `row ${i}    result`).join("\n");
  const stderr = "warning: example";
  const result = {
    id: crypto.randomUUID(),
    sessionId,
    started: 1,
    finished: 2,
    status: "SUCCEEDED",
    sequence: 3,
    text: "检查输出",
    answer: "检查完成",
    steps: [
      {
        id: crypto.randomUUID(),
        tool: "bash",
        status: "success",
        exitCode: 0,
        command,
        stdout,
        stderr,
      },
      ...["[已隐藏可能包含凭据的内容]", "echo … [已截断]"].map((command) => ({
        id: crypto.randomUUID(),
        tool: "bash",
        status: "success",
        command,
        exitCode: 0,
      })),
    ],
  };
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "输出", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({ json: [result] }),
  );
  await page.goto(`/c/${sessionId}`);
  const steps = page.locator(".bash-step");
  const first = steps.first();
  const summary = first.locator("summary");
  await summary.click();
  await expect(first.locator(".tool-command")).toHaveText(command);
  await page.mouse.move(0, 0);
  await summary.focus();
  await page.keyboard.press("Tab");
  const copy = first.getByRole("button", { name: "复制命令" });
  await expect(copy).toBeFocused();
  await expect(copy).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  for (const [label, text] of [
    ["标准输出", stdout],
    ["标准错误", stderr],
  ]) {
    const stream = first.locator(`pre[title="${label}"]`);
    await stream.hover();
    await first.getByRole("button", { name: `复制${label}` }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  }
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await summary.evaluate((el) => el.clientHeight <= 36)).toBe(true);
  expect(await first.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(
    await first.locator('pre[title="标准输出"]').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0;
    }),
  ).toBe(true);
  await summary.click();
  for (const i of [1, 2]) {
    const step = steps.nth(i);
    await step.locator("summary").click();
    await expect(step.getByText("无输出")).toBeVisible();
    await expect(step.getByRole("button", { name: "复制命令" })).toHaveCount(0);
  }
});

test("reports staged saves separately from publication and preserves recovery guidance", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const started = Date.now() - 62500;
  const draft = {
    id,
    sessionId,
    started,
    finished: null,
    sequence: 4,
    status: "RUNNING",
    text: "保存组件",
    answer: "",
    runtimeId: crypto.randomUUID(),
    steps: [
      { id: crypto.randomUUID(), tool: "bash", status: "failed" },
      { id: crypto.randomUUID(), tool: "save", status: "success" },
      { id: crypto.randomUUID(), tool: "bash", status: "running", command: "wc -c /work/App.tsx" },
    ],
  };
  const end = { ...draft, sequence: 5, status: "INTERRUPTED", finished: started + 63500 };
  await page.setViewportSize({ width: 390, height: 780 });
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "进度", target: null }] }),
  );
  let ended = false;
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({ json: [ended ? end : draft] }),
  );
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(`**/v1/runs/${id}/events?after=4`, async (route) => {
    await gate;
    await route.fulfill({
      contentType: "text/event-stream",
      body: `id: 5\ndata: ${JSON.stringify({ type: "run.finished", runId: id, sequence: 5, run: end })}\n\n`,
    });
  });
  await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
  const progress = page.locator(".run-progress");
  try {
    await expect(progress.getByRole("status")).toHaveText("执行 Bash");
    await expect(progress.getByRole("timer")).toContainText("已用 1 分");
    await expect(progress).toContainText("已结束 2 步，其中 1 步失败");
    await expect(progress).toContainText("暂存成功 1 次，待发布");
    await expect(page.locator(".steps")).toContainText("已暂存");
    await expect(page.locator(".assistant a[download]")).toHaveCount(0);
    expect(await progress.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    ended = true;
    finish();
  }
  await expect(page.getByRole("button", { name: "继续", exact: true })).toBeVisible();
  await expect(progress).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".recovery")).toContainText("暂存的文件未发布");
  await expect(page.locator(".recovery")).toContainText("先检查 /work");
  await expect(page.locator(".assistant a[download]")).toHaveCount(0);
});

test("keeps live work and failures in view and restores recorded step timings", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const started = Date.now() - 30000;
  const steps = [
    { id: crypto.randomUUID(), tool: "bash", status: "running", phase: "preparing", started },
    {
      id: crypto.randomUUID(),
      tool: "bash",
      status: "failed",
      command: "ls missing",
      stderr: "missing: No such file",
      exitCode: 2,
    },
    ...Array.from({ length: 4 }, (_, i) => ({
      id: crypto.randomUUID(),
      tool: "read",
      name: `module-${i}.ts`,
      status: "success",
    })),
    {
      id: crypto.randomUUID(),
      tool: "bash",
      command: "python3 test.py",
      status: "success",
      started,
      finished: started + 1200,
      exitCode: 0,
      stdout: "ok",
      changes: [
        { name: "src/App.tsx", kind: "modified" },
        { name: "test.py", kind: "created" },
      ],
      changesTotal: 2,
    },
  ];
  const draft = {
    id,
    sessionId,
    started,
    finished: null,
    status: "RUNNING",
    sequence: 8,
    text: "检查项目并运行测试",
    answer: "",
    steps,
    context: {
      source: "new",
      priorTurns: 0,
      missingTurns: 0,
      recoveredTurns: 0,
      omittedTurns: 0,
      truncatedAnswers: 0,
      transcriptMissing: false,
      modelProgress: { calls: 3, input: 1200, output: 300, read: 100, write: 0, limitHits: 1 },
    },
  };
  const command = `python3 ${"test/".repeat(38)}check.py`;
  const executing = [{ ...steps[0], phase: "executing", command }, ...steps.slice(1)];
  const end = {
    ...draft,
    steps: executing,
    status: "CANCELLED",
    finished: Date.now(),
    sequence: 10,
  };
  let done = false;
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "项目检查", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({
      json: [done ? end : draft],
    }),
  );
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let finish = () => {};
  const final = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let connections = 0;
  await page.route(`**/v1/runs/${id}/events?after=*`, async (route) => {
    const resumed = connections++ > 0;
    await (resumed ? final : gate);
    const event = resumed
      ? { type: "run.finished", runId: id, sequence: 10, run: end }
      : { type: "tool.updated", runId: id, sequence: 9, steps: executing };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `retry: 150\n\nid: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`,
    });
  });
  await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
  const panel = page.locator(".steps");
  try {
    await expect(panel).toContainText("准备参数");
    await expect(panel.getByText("missing: No such file")).toBeHidden();
    await expect(panel.getByText("1.2 秒")).toBeVisible();
    await expect(panel).toContainText("修改 src/App.tsx");
    await expect(page.locator(".run-progress")).toContainText("1,600 tokens");
    await expect(page.locator(".run-progress")).toContainText("已触及单次输出上限 1 次");
    await expect(panel.getByText(/module-0/)).toHaveCount(0);
    await panel.getByRole("button", { name: /展开其余/ }).click();
    await expect(panel.getByText(/module-0/)).toBeVisible();
    await page.setViewportSize({ width: 360, height: 760 });
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    release();
    await expect(panel.getByText(command)).toBeVisible();
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 760 });
      expect(
        await panel
          .locator("li")
          .evaluateAll((rows) =>
            rows.every((row) => row.clientHeight <= 36 && row.scrollWidth <= row.clientWidth),
          ),
      ).toBe(true);
    }
    await panel.getByText("ls missing").click();
    await expect(panel.getByText("missing: No such file")).toBeVisible();
    await panel.getByText(command).click();
    await expect(panel.getByText("状态待确认")).toBeVisible();
    await expect(panel.locator("li")).toHaveCount(7);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    done = true;
    release();
    finish();
  }
  await expect(panel.getByText("已中断")).toBeVisible();
  await page.reload();
  await expect(panel.getByText("已中断")).toBeVisible();
  await expect(panel.getByText("1.2 秒")).toBeVisible();
  await expect(panel.locator(".spin")).toHaveCount(0);
});

test("keeps a timing-only reasoning event visible without inventing a duration", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "计时", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({
      json: [
        {
          id: crypto.randomUUID(),
          sessionId,
          started: Date.now() - 10000,
          finished: Date.now(),
          status: "SUCCEEDED",
          sequence: 3,
          text: "测试",
          answer: "完成",
          thinking: { durationMs: 1, text: "" },
          context: {
            source: "new",
            priorTurns: 0,
            missingTurns: 0,
            recoveredTurns: 0,
            omittedTurns: 0,
            truncatedAnswers: 0,
            transcriptMissing: false,
            firstOutputMs: 6100,
          },
        },
      ],
    }),
  );
  await page.goto(`/c/${sessionId}`);
  await expect(page.locator(".phase")).toHaveText("已思考（用时未知）");
  await expect(page.locator(".assistant")).toContainText("首段正文 6.1 秒");
});

test("keeps long-session recovery limits visible after reload", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const run = {
    id: crypto.randomUUID(),
    sessionId,
    status: "SUCCEEDED",
    started: 1,
    finished: 2,
    text: "继续",
    answer: "已恢复",
    sequence: 2,
    context: {
      source: "postgres",
      priorTurns: 21,
      missingTurns: 0,
      recoveredTurns: 16,
      omittedTurns: 5,
      omittedSteering: 2,
      truncatedAnswers: 15,
      transcriptMissing: false,
      lastInputTokens: 349,
      modelContextWindow: 258400,
      compacted: true,
      reasoningOutputTokens: 27,
      modelFirstEventMs: 412,
      queueMs: 0,
    },
    usage: { input: 298, output: 51, read: 51, write: 0, cost: null },
  };
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null, agents: [] } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: "长会话", target: null }] });
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [run] });
    return route.abort();
  });
  await page.goto(`/c/${sessionId}`);
  await expect(page.getByText(run.answer, { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "400 tokens" }).click();
  await expect(page.locator(".usage")).toContainText("其中推理27");
  await expect(page.locator(".usage")).toContainText("首次模型事件412 ms");
  await expect(page.locator(".usage")).toContainText("排队0 ms");
  await expect(page.locator(".usage")).not.toContainText("SDK 首 Token");
  await page.locator('[aria-controls="execution-info"]').click();
  const context = page.getByRole("region", { name: "本轮上下文" });
  for (const label of [
    "从已保存的消息恢复",
    "历史 21 轮 · 补入 16 轮",
    "未补入 5 轮",
    "未补入 2 条追加指令",
    "15 条历史回复未完整补入",
    "最近一次调用输入 349 tokens",
    "模型上下文窗口 258,400 tokens",
    "本轮已压缩上下文",
  ]) {
    await expect(context.getByText(label)).toBeVisible();
  }
  await expect(context).not.toContainText("压缩前");
  expect(await context.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("shows distinct model rejection reasons after refresh", async ({ page }) => {
  const sessionId = crypto.randomUUID();
  const runs = [
    "model_auth",
    "model_billing",
    "model_rate_limit",
    "model_unavailable",
    "model_request",
  ].map((failure, i) => ({
    id: crypto.randomUUID(),
    sessionId,
    started: 1000 + i,
    finished: 1100 + i,
    sequence: 2,
    status: "FAILED",
    failure,
    text: "测试请求",
    answer: "",
  }));
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "模型服务", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) => route.fulfill({ json: runs }));
  await page.goto(`/c/${sessionId}`);
  await expect(page.getByText(/模型服务已限流/)).toBeVisible();
  await page.reload();
  for (const label of ["拒绝访问", "报告计费问题", "已限流", "暂时不可用", "未接受请求"])
    await expect(page.getByText(new RegExp(`模型服务${label}`))).toBeVisible();
  await expect(page.getByRole("textbox")).toBeEnabled();
});

test("reports cumulative usage without inventing request counts during Codex compaction", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const turn = {
    id: crypto.randomUUID(),
    sessionId,
    started: Date.now(),
    finished: null,
    status: "RUNNING",
    sequence: 1,
    text: "继续",
    answer: "",
    context: {
      source: "postgres",
      priorTurns: 1,
      missingTurns: 0,
      recoveredTurns: 1,
      omittedTurns: 0,
      truncatedAnswers: 0,
      transcriptMissing: false,
      modelPhase: "compacting",
      modelProgress: { input: 310, output: 80, read: 10, write: 0 },
      reasoningOutputTokens: 20,
    },
  };
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "会话", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) => route.fulfill({ json: [turn] }));
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/v1/runs/${turn.id}/events?after=*`, async (route) => {
    await gate;
    await route.fulfill({ status: 204 });
  });
  try {
    await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
    const panel = page.locator(".run-progress");
    await expect(panel).toContainText("正在压缩上下文");
    await expect(panel).toContainText("本轮累计 400 tokens");
    await expect(panel).not.toContainText("次模型请求");
  } finally {
    release();
  }
});
