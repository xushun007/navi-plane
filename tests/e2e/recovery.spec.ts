import { expect, type Page, test } from "@playwright/test";

test.use({
  channel: "chrome",
  baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173",
});

function turn(status: string, text: string, answer = "") {
  return {
    id: crypto.randomUUID(),
    started: Date.now(),
    finished: status === "RUNNING" ? null : Date.now(),
    sequence: 3,
    status,
    text,
    answer,
    files: [
      {
        id: crypto.randomUUID(),
        name: "plan.txt",
        bytes: 12,
        kind: "input",
        sha256: "1".repeat(64),
      },
    ],
  };
}

async function setup(
  page: Page,
  last: ReturnType<typeof turn> & {
    failure?: string;
    origin?: { source: string; eventId: string };
  },
) {
  const sessionId = crypto.randomUUID();
  const history = [turn("INTERRUPTED", "第一轮", "之前的回复"), last];
  const posts: unknown[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: "恢复对话", target: null }] });
    if (path !== `/v1/sessions/${sessionId}/runs`) return route.abort();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      posts.push(body);
      if (body.continueFrom && body.continueFrom !== history.at(-1)?.id)
        return route.fulfill({ status: 409, json: { code: "STALE_CONTINUATION" } });
      await gate;
      const next = turn("SUCCEEDED", body.text, "新回复");
      history.push(next);
      return route.fulfill({ json: { ...next, sessionId } });
    }
    return route.fulfill({ json: history.map((run) => ({ ...run, sessionId })) });
  });
  await page.goto(`/c/${sessionId}`);
  await expect(page.locator(".assistant")).toHaveCount(2);
  return { posts, history, release, input: page.getByRole("textbox", { name: "输入消息" }) };
}

test("continues the latest interrupted turn once and retains partial output", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const last = turn("INTERRUPTED", "写作", "未完成的回复");
  const { posts, release, input } = await setup(page, last);
  await page.reload();
  const action = page.getByRole("button", { name: "继续", exact: true });
  await expect(action).toHaveCount(1);
  await input.fill("未发消息");
  await expect(action).toBeDisabled();
  await expect(input).toHaveValue("未发消息");
  await input.clear();
  await action.click();
  await expect.poll(() => posts.length).toBe(1);
  await expect(action).toBeDisabled();
  await expect(input).toBeDisabled();
  release();
  await expect(page.getByText("新回复")).toBeVisible();
  await expect(action).toHaveCount(0);
  expect(posts).toEqual([{ text: "继续", files: [], continueFrom: last.id }]);
  await page.reload();
  await expect(page.getByText("未完成的回复")).toBeVisible();
  await expect(page.locator(".user .content").last()).toHaveText("继续");
  await expect(action).toHaveCount(0);
});

for (const status of ["FAILED", "CANCELLED"]) {
  test(`${status} restores only text and waits for confirmation`, async ({ page }) => {
    const { posts, release, input } = await setup(page, turn(status, "总结\n计划"));
    const edit = page.getByRole("button", { name: "重新编辑" });
    await expect(page.getByRole("button", { name: "继续", exact: true })).toHaveCount(0);
    await expect(page.getByText(/原附件需重新选择/)).toBeVisible();
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "添加附件" }).click();
    await (await picker).setFiles({
      name: "draft.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("a"),
    });
    await expect(edit).toBeDisabled();
    await page.getByRole("button", { name: "移除 draft.txt" }).click();
    await edit.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("总结\n计划");
    await expect(edit).toBeDisabled();
    expect(posts).toHaveLength(0);
    await input.fill("改写计划");
    release();
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(page.getByText("新回复")).toBeVisible();
    expect(posts).toEqual([{ text: "改写计划", files: [] }]);
    await expect(edit).toHaveCount(0);
  });
}

test("does not continue a stale turn after another tab advances the session", async ({ page }) => {
  const { posts, history } = await setup(page, turn("INTERRUPTED", "上轮"));
  history.push(turn("SUCCEEDED", "另一页", "最新回复"));
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await expect(page.getByText("最新回复", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("未发送");
  await expect(page.locator(".recovery")).toHaveCount(0);
  expect(posts).toEqual([{ text: "继续", files: [], continueFrom: history[1].id }]);
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("");
});

test("keeps the composer empty if refreshing a rejected continuation fails", async ({ page }) => {
  const { history, input } = await setup(page, turn("INTERRUPTED", "上轮"));
  history.push(turn("SUCCEEDED", "更新", "内容"));
  await page.route("**/v1/sessions/*/runs", (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  const action = page.getByRole("button", { name: "继续", exact: true });
  await action.click();
  await expect(page.getByRole("alert")).toContainText("无法加载最新消息");
  await expect(input).toHaveValue("");
  await expect(action).toBeEnabled();
});

test("retries an unconfirmed continuation with the same key and precondition", async ({ page }) => {
  const last = turn("INTERRUPTED", "上轮");
  const { input, release } = await setup(page, last);
  const keys: string[] = [];
  await page.route("**/v1/sessions/*/runs", (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    expect(request.postDataJSON()).toEqual({ text: "继续", files: [], continueFrom: last.id });
    keys.push(request.headers()["idempotency-key"]);
    return keys.length <= 2 ? route.abort("failed") : route.fallback();
  });
  const action = page.getByRole("button", { name: "继续", exact: true });
  await action.click();
  await expect(page.getByRole("alert")).toContainText("未收到提交确认");
  await expect(input).toHaveValue("");
  release();
  await action.click();
  await expect(page.getByText("新回复")).toBeVisible();
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(new Set(keys).size).toBe(1);
});

test("shows confirmed pre-execution rejection without replaying on reload", async ({ page }) => {
  const { posts } = await setup(page, { ...turn("FAILED", "请处理"), failure: "not_started" });
  await page.reload();
  await expect(page.getByText(/本次没有开始执行/)).toBeVisible();
  await expect(page.getByRole("button", { name: "重新编辑" })).toBeVisible();
  expect(posts).toEqual([]);
});

test("identifies external input separately from the message after reload", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 780 });
  const origin = { source: "code-review", eventId: "a".repeat(128) };
  const { posts } = await setup(page, {
    ...turn("SUCCEEDED", "Review this change", "Done"),
    origin,
  });
  await page.reload();
  const last = page.locator(".user").last();
  await expect(last.locator(".event-origin")).toHaveText(
    `HTTP 事件 · ${origin.source} · ${origin.eventId}`,
  );
  await expect(last.locator(".content")).toHaveText("Review this change");
  expect(await last.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(posts).toEqual([]);
});

for (const [failure, message] of [
  ["workspace_missing", "未找到所需的工作区文件"],
  ["workspace_invalid", "工作区未通过安全校验"],
  ["workspace_unavailable", "无法准备工作区"],
] as const) {
  test(`explains ${failure} after reload without replaying the request`, async ({ page }) => {
    const { posts } = await setup(page, { ...turn("FAILED", "请处理"), failure });
    await page.reload();
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(message);
    await expect(alert).toContainText("本轮未请求模型");
    await expect(alert).not.toContainText("模型请求失败");
    expect(posts).toEqual([]);
  });
}
