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
    await page.route(`**/v1/runs/${id}/events`, async (route) => {
      await waiting;
      await route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify(end)}\n\n`,
      });
    });
    await page.goto(`/#${sessionId}`, { waitUntil: "domcontentloaded" });
    const phase = page.locator(".phase");
    await expect(phase).toHaveText("正在思考");
    await expect(page.locator(".thought-text")).toBeVisible();
    complete = true;
    finish();
    await expect(phase).toHaveText("已思考 2.3 秒");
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
    await page.getByRole("button", { name: "复制代码" }).click();
    await expect(page.getByText("已复制", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "跳到最新消息" }).click();
    const copy = page.getByRole("button", { name: "复制回复" });
    await expect(copy).toBeInViewport();
    await copy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(answer);
    const input = page.getByRole("textbox", { name: "输入消息" });
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("2");
    await expect(input).toHaveValue("第一行\n2");
  });
}
