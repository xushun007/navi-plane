import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

const origin = `http://${"f".repeat(48)}.localhost:4321/`;
function ready(port = 5173) {
  return { state: "ready", url: origin, port, expiresAt: Date.now() + 1800000 };
}

async function visit(page: Page, history = false) {
  const id = crypto.randomUUID(),
    local = crypto.randomUUID();
  const target = {
    ref: "a".repeat(64),
    model: "test",
    sandbox: true,
    cloud: { allowInternet: false },
  };
  const run = {
    id: crypto.randomUUID(),
    sessionId: id,
    text: "启动应用",
    answer: "已启动",
    status: "SUCCEEDED",
    sequence: 1,
    started: 1,
    finished: 2,
    steps: [{ id: crypto.randomUUID(), tool: "bash", status: "success", command: "npm run dev" }],
  };
  const checks: unknown[] = [];
  const loads: string[] = [];
  let response: unknown = ready();
  await page.route("**/v1/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [
          { id, title: "预览测试", target },
          { id: local, title: "本地", target: null },
        ],
      });
    if (path.endsWith("/runs"))
      return route.fulfill({ json: history && path.includes(id) ? [run] : [] });
    if (path === `/v1/sessions/${id}/preview` && req.method() === "POST") {
      checks.push(req.postDataJSON());
      return route.fulfill({ json: response });
    }
    return route.abort();
  });
  await page.route(origin, (route) => {
    loads.push(route.request().headers().referer ?? "none");
    return route.fulfill({ contentType: "text/html", body: '<input aria-label="Test">' });
  });
  await page.goto(`/c/${id}`);
  const trigger = page.getByRole("button", { name: "实时预览" });
  const panel = page.getByRole("dialog", { name: "实时预览" });
  return {
    local,
    checks,
    loads,
    trigger,
    panel,
    answer: (value: unknown) => {
      response = value;
    },
  };
}

test("discovers after Bash and waits for consent, retaining the isolated app when minimized", async ({
  page,
}) => {
  const { local, checks, loads, trigger, panel } = await visit(page, true);
  await expect(trigger).toHaveAttribute("title", "可预览端口 5173");
  expect(checks).toEqual([{}]);
  await trigger.click();
  await expect(panel.getByText("已发现端口 5173")).toBeVisible();
  expect(loads).toEqual([]);
  await panel.getByRole("button", { name: "启动预览" }).click();
  const frame = panel.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  const input = frame.contentFrame().getByLabel("Test");
  await input.fill("kept");
  await panel.getByRole("button", { name: "手机宽度" }).click();
  await expect(frame).toHaveCSS("width", "390px");
  await panel.getByRole("button", { name: "收起预览" }).click();
  await trigger.click();
  await expect(input).toHaveValue("kept");
  expect(loads).toEqual(["none"]);
  await panel.getByRole("button", { name: "刷新预览" }).click();
  await expect.poll(() => loads.length).toBe(2);
  expect(checks).toEqual([{}, { port: 5173 }]);
  await page.keyboard.press("Control+k");
  await page.getByRole("navigation").getByRole("button", { name: "本地" }).click();
  await expect(page).toHaveURL(`/c/${local}`);
  await expect(trigger).toHaveCount(0);
  await expect(frame).toHaveCount(0);
});

test("handles paused sandboxes, invalid ports, unsafe origins and expired links on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 780 });
  const { answer, checks, loads, trigger, panel } = await visit(page);
  answer({ state: "paused" });
  await trigger.click();
  await expect(panel.getByText(/已休眠/)).toBeVisible();
  await panel.getByLabel("端口").fill("49983");
  await panel.getByRole("button", { name: "检查端口" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  expect(checks).toEqual([{}]);
  answer({ ...ready(8080), url: page.url() });
  await panel.getByLabel("端口").fill("8080");
  await panel.getByRole("button", { name: "检查端口" }).click();
  await expect(panel.getByText(/未能安全连接/)).toBeVisible();
  expect(checks.at(-1)).toEqual({ port: 8080 });
  answer({ ...ready(8080), expiresAt: Date.now() + 2000 });
  await panel.getByRole("button", { name: "重试" }).click();
  await panel.getByRole("button", { name: "启动预览" }).click();
  await expect(panel.getByText(/已过期/)).toBeVisible();
  await expect(panel.locator("iframe")).toHaveCount(0);
  expect(loads).toEqual(["none"]);
  expect(await panel.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(true);
});

test("idle sessions only probe on demand and keep failures recoverable without starting an app", async ({
  page,
}) => {
  const { answer, checks, loads, trigger, panel } = await visit(page);
  answer({ state: "idle" });
  await expect(trigger).toBeVisible();
  expect(checks).toHaveLength(0);
  await trigger.click();
  await expect(panel.getByText(/未发现监听端口/)).toBeVisible();
  answer({ state: "unavailable" });
  await panel.getByRole("button", { name: "重试" }).click();
  await expect(panel.getByText(/云沙箱暂不可用/)).toBeVisible();
  answer({ state: "disabled" });
  await panel.getByRole("button", { name: "重试" }).click();
  await expect(panel.getByText(/当前环境未启用/)).toBeVisible();
  expect(checks).toEqual([{}, {}, {}]);
  expect(loads).toHaveLength(0);
});
