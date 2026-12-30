import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("isolates the dashboard, switches windows and handles stale and revoked data", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  let failure = 0;
  const requests: string[] = [];
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    if (url.pathname !== "/v1/dashboard") return route.abort();
    if (failure) return route.fulfill({ status: failure });
    const hours = url.searchParams.get("hours");
    const slots = hours === "24" ? 24 : hours === "168" ? 28 : 12;
    const run = { id: crypto.randomUUID(), sessionId, started: now - 3000 };
    return route.fulfill({
      json: {
        actor: { tenantId: "test", ownerId: "operator" },
        at: now,
        hours,
        resources: { active: 0, preparing: 0, queued: 1, globalFull: true, ownerLimit: 1 },
        nodes: [
          { slot: 1, healthy: true, runtimeId: crypto.randomUUID(), active: 1, capacity: 2 },
          { slot: 2, healthy: false, runtimeId: null, active: null, capacity: null },
        ],
        buckets: Array.from({ length: slots }, (_, i) => ({
          succeeded: i === 0 ? 3 : 0,
          failed: i === 0 ? 1 : 0,
          interrupted: 0,
          cancelled: i === 0 ? 4 : 0,
        })),
        p95Ms: 1330,
        phaseTimings: [{ key: "modelFirstEventMs", samples: 7, p50Ms: 300, p95Ms: 558 }],
        tokens: 125,
        metered: 1,
        incidents: [{ ...run, status: "FAILED", reason: "model", finished: now - 1000 }],
        live: [{ ...run, id: crypto.randomUUID(), phase: "queued" }],
      },
    });
  });
  await page.goto("/dashboard");
  await expect(page.locator(".phases")).toContainText("P95 558 ms");
  await expect(page.locator(".phases")).toContainText("P50 300 ms · 7 次");
  await expect(page.locator(".phases")).not.toContainText("SDK 首 Token");
  await expect(page.getByText("75.0%")).toBeVisible();
  await expect(page.getByText("1 / 2 在线")).toBeVisible();
  await expect(page.getByText("模型请求异常")).toBeVisible();
  await expect(page.getByRole("link")).toHaveAttribute("href", `/c/${sessionId}`);
  await page.getByRole("button", { name: "每 30 秒" }).click();
  await page.getByRole("button", { name: "7 天" }).click();
  await expect(page.locator(".bars button")).toHaveCount(28);
  await page.getByRole("button", { name: "进行中" }).click();
  await expect(page.getByText("排队中")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  failure = 503;
  await page.getByRole("button", { name: "刷新看板" }).click();
  await expect(page.getByRole("alert")).toContainText("上次成功");
  await expect(page.getByText("排队中")).toBeVisible();
  failure = 403;
  await page.getByRole("button", { name: "刷新看板" }).click();
  await expect(page.getByRole("alert")).toContainText("权限");
  await expect(page.getByText("排队中")).toHaveCount(0);
  expect([...new Set(requests)]).toEqual(["/v1/dashboard"]);
});
