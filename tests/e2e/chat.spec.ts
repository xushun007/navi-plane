import { expect, test } from "@playwright/test";
import { offlineFixture } from "./offlineFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("run a case, reload and stop a follow-up", async ({ page }, testInfo) => {
  page.on("pageerror", (error) => console.error(error.message));
  await offlineFixture(page);
  await page.goto("/");
  await expect(page.getByText("服务在线")).toBeVisible();
  await expect(page).toHaveURL("/");
  await page.screenshot({ path: testInfo.outputPath("home.png") });
  await page.getByRole("textbox", { name: "输入消息" }).fill("计算 24 × 7");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator("small.RUNNING")).toBeVisible();
  await expect(page.locator(".assistant .content")).toHaveText(/^24.{0,8}$/);
  await expect(page).toHaveURL(/\/c\/[a-f0-9-]{36}$/);
  const conversation = page.url();
  await page.reload();
  await expect(page.getByText("24 × 7 = 168")).toBeVisible();
  await expect(page.getByText(/执行成功/)).toBeVisible();
  await page.reload();
  await expect(page.getByText("24 × 7 = 168")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("result.png") });
  await page.getByRole("textbox").fill("你好");
  await page.getByRole("button", { name: "发送" }).click();
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.locator("small.CANCELLED")).toBeVisible();
  await expect(page).toHaveURL(conversation);
  await page.getByRole("button", { name: "新建会话" }).click();
  await expect(page).toHaveURL("/");
  await page.goBack();
  await expect(page).toHaveURL(conversation);
  await expect(page.getByText("24 × 7 = 168")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/");
  await expect(page.locator(".assistant")).toHaveCount(0);
});

test("deduplicates a request and rejects overlapping writes", async ({ request }) => {
  const response = await request.post("/v1/sessions");
  const session = await response.json();
  const url = `/v1/sessions/${session.id}/runs`;
  const submit = (key: string) =>
    request.post(url, { headers: { "Idempotency-Key": key }, data: { text: "反转 Navi Plane" } });
  const key = crypto.randomUUID();
  const initial = await (await submit(key)).json();
  expect(initial.status).toBe("RUNNING");
  expect((await (await submit(key)).json()).id).toBe(initial.id);
  const busy = await submit(crypto.randomUUID());
  expect(busy.status()).toBe(409);
  expect(await busy.json()).toEqual({ code: "SESSION_BUSY" });
  const conflict = await request.post(url, {
    headers: { "Idempotency-Key": key },
    data: { text: "different" },
  });
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toEqual({ code: "KEY_CONFLICT" });
  expect(await (await request.get(url)).json()).toHaveLength(1);
});

test("rejects inbound automation in anonymous local mode", async ({ request }) => {
  const me = await (await request.get("/v1/me")).json();
  test.skip(me.tenantId !== "local", "Only applies to anonymous mode");
  const response = await request.post("/v1/events", {
    data: { source: "local", eventId: crypto.randomUUID(), ref: null, text: "hello" },
  });
  expect(response.status()).toBe(403);
  expect(await response.json()).toEqual({ code: "AUTH_REQUIRED" });
});

test("opens session search from a hidden sidebar and follows the selected session's configuration", async ({
  page,
}) => {
  const target = { model: "default", ref: "a".repeat(64) };
  const other = { model: "review", ref: "b".repeat(64) };
  const id = crypto.randomUUID();
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities")
      return route.fulfill({ json: { target, defaults: [target, other] } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [
          { id: crypto.randomUUID(), title: "周报", target },
          { id, title: "审阅文档", target: other },
        ],
      });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "切换侧栏" }).click();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("searchbox", { name: "搜索会话" });
  await expect(search).toBeFocused();
  await search.fill("不存在");
  await expect(page.getByText("没有匹配的会话")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("REVIEW");
  await expect(page.getByRole("navigation").getByRole("button")).toHaveCount(1);
  await search.press("Enter");
  await expect(page).toHaveURL(`/c/${id}`);
  await page.getByRole("button", { name: "能力中心" }).click();
  await expect(page.getByLabel("查看能力配置")).toHaveValue(other.ref);
});
