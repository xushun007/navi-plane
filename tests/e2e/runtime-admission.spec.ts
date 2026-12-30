import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("confirms runtime-specific draining and shows outstanding reservations without retrying a lost response", async ({
  page,
}) => {
  const runtimeId = crypto.randomUUID();
  let allowed = false;
  const revision = crypto.randomUUID();
  let paused = false;
  let reserved = 1;
  let posts = 0;
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/v1/dashboard")
      return route.fulfill({
        json: {
          actor: { tenantId: "test", ownerId: "operator" },
          at: Date.now(),
          hours: "24",
          canManageRuntimes: allowed,
          resources: { active: 0, preparing: 0, queued: 0, globalFull: false, ownerLimit: 0 },
          nodes: [
            {
              slot: 1,
              healthy: true,
              runtimeId,
              active: 0,
              capacity: 2,
              admission: { reserved, paused, revision: paused ? revision : null },
            },
          ],
          buckets: Array.from({ length: 24 }, () => ({
            succeeded: 0,
            failed: 0,
            interrupted: 0,
            cancelled: 0,
          })),
          tokens: 0,
          metered: 0,
          p95Ms: null,
          incidents: [],
          live: [],
        },
      });
    if (path !== `/v1/runtimes/${runtimeId}/admission`) return route.abort();
    expect(req.method()).toBe("POST");
    expect(req.postDataJSON()).toEqual({ paused: !paused, revision: paused ? revision : null });
    posts++;
    paused = !paused;
    if (posts === 2) return route.abort();
    return route.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/dashboard");
  await expect(page.getByText("接单中", { exact: true })).toBeVisible();
  const pause = page.getByRole("button", { name: "暂停节点 1 接单" });
  await expect(pause).toHaveCount(0);
  allowed = true;
  const refresh = page.getByRole("button", { name: "刷新看板" });
  await refresh.click();
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain(runtimeId);
    await dialog.dismiss();
  });
  await pause.click();
  expect(posts).toBe(0);
  page.once("dialog", (dialog) => dialog.accept());
  await pause.click();
  await expect(page.getByText("排空中", { exact: true })).toBeVisible();
  reserved = 0;
  await refresh.click();
  await expect(page.getByText("已暂停", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "恢复节点 1 接单" }).click();
  await expect(page.getByText(/未收到操作确认/)).toBeVisible();
  await expect(pause).toBeVisible();
  expect(posts).toBe(2);
});
