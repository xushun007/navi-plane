import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

const guest = {
  state: "running",
  id: "sbx-00000000-1234-4567-abcd-111111111111",
  cpu: 2,
  memoryMB: 4096,
  startedAt: Date.now() - 120000,
  lastUsedAt: Date.now(),
  activeMs: 120000,
  estimatedCny: 0.0104,
  busy: false,
  idleSeconds: 1800,
  retentionSeconds: 86400,
};

async function visit(page: Page, initial = guest) {
  const sessionId = crypto.randomUUID();
  const local = crypto.randomUUID();
  const target = {
    model: "test",
    ref: "a".repeat(64),
    sandbox: true,
    cloud: { allowInternet: false },
  };
  let next = initial;
  let failure = 0;
  let reads = 0;
  const posts: unknown[] = [];
  await page.route("**/v1/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [
          { id: sessionId, title: "测试沙箱", target },
          { id: local, title: "本地", target: null },
        ],
      });
    if (path.endsWith("/runs")) return route.fulfill({ json: [] });
    if (path === `/v1/sessions/${sessionId}/sandbox`) {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        posts.push(body);
        if (!failure)
          next = {
            ...next,
            state:
              body.action === "pause"
                ? "paused"
                : body.action === "destroy"
                  ? "released"
                  : "running",
          };
      } else reads++;
      if (failure) return route.fulfill({ status: failure });
      return route.fulfill({ json: next });
    }
    return route.abort();
  });
  await page.goto(`/#${sessionId}`);
  const trigger = page.getByRole("button", { name: "云沙箱资源" });
  await trigger.click();
  const panel = page.getByRole("dialog", { name: "云沙箱资源" });
  await expect(panel).toBeVisible();
  return {
    posts,
    panel,
    trigger,
    local,
    refresh: panel.getByRole("button", { name: "刷新沙箱状态" }),
    fail: (status: number) => {
      failure = status;
    },
    update: (value: typeof guest) => {
      next = value;
    },
    reads: () => reads,
  };
}

test("shows cloud resources, pauses, resumes and confirms destruction against the displayed ID", async ({
  page,
}) => {
  const { panel, posts, trigger, local } = await visit(page);
  await expect(panel.getByText(guest.id)).toBeVisible();
  for (const text of ["运行中", "2 vCPU", "4 GiB", "2 分钟", "¥0.0104"])
    await expect(panel.getByText(text, { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "休眠" }).click();
  await expect(panel.getByText("已休眠")).toBeVisible();
  await panel.getByRole("button", { name: "唤醒" }).click();
  await expect(panel.getByText("运行中")).toBeVisible();
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "取消" }).click();
  expect(posts).toHaveLength(2);
  await panel.getByRole("button", { name: "销毁" }).click();
  await panel.getByRole("button", { name: "确认销毁" }).click();
  await expect(panel.getByText("已释放")).toBeVisible();
  expect(posts).toEqual(["pause", "resume", "destroy"].map((action) => ({ action, id: guest.id })));
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await trigger.click();
  await expect(panel.getByText("已释放")).toBeVisible();
  await page.evaluate((id) => {
    location.hash = id;
  }, local);
  await expect(trigger).toHaveCount(0);
  await expect(panel).toHaveCount(0);
});

test("mobile preserves a usable panel and blocks stale, busy and unconfirmed operations", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { panel, posts, refresh, fail, update } = await visit(page, {
    ...guest,
    id: `sbx-${"a".repeat(150)}`,
    busy: true,
  });
  const pause = panel.getByRole("button", { name: "休眠" });
  await expect(pause).toBeDisabled();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  update(guest);
  await refresh.click();
  await expect(pause).toBeEnabled();
  fail(409);
  await pause.click();
  await expect(panel.getByRole("alert")).toContainText("沙箱已变更");
  await expect(pause).toBeDisabled();
  fail(0);
  await refresh.click();
  await expect(pause).toBeEnabled();
  fail(503);
  await pause.click();
  await expect(panel.getByRole("alert")).toContainText("操作结果未确认");
  fail(0);
  update({ ...guest, state: "paused" });
  await refresh.click();
  await expect(panel.getByRole("button", { name: "唤醒" })).toBeEnabled();
  expect(posts).toHaveLength(2);
});

test("polls only while open and never creates an instance from the resource panel", async ({
  page,
}) => {
  await page.clock.install();
  const { panel, posts, reads, update } = await visit(page, { ...guest, state: "empty" });
  await expect(panel.getByText("未创建")).toBeVisible();
  update(guest);
  await page.clock.fastForward(11000);
  await expect(panel.getByText("运行中")).toBeVisible();
  await panel.getByRole("button", { name: "关闭沙箱面板" }).click();
  const before = reads();
  await page.clock.fastForward(11000);
  expect(reads()).toBe(before);
  expect(posts).toHaveLength(0);
});
