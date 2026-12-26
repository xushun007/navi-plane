import { expect, test } from "@playwright/test";
import { offlineFixture } from "./offlineFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("run a case, reload and stop a follow-up", async ({ page }, testInfo) => {
  page.on("pageerror", (error) => console.error(error.message));
  await offlineFixture(page);
  await page.goto("/");
  await expect(page.getByText("服务在线")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("home.png") });
  await page.getByRole("textbox", { name: "输入消息" }).fill("计算 24 × 7");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator("small.RUNNING")).toBeVisible();
  await expect(page.locator(".assistant .content")).toHaveText(/^24.{0,8}$/);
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
