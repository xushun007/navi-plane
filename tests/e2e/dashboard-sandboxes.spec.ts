import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("reviews owned sandbox conflicts, confirms a specific release and reconciles lost acknowledgements", async ({
  page,
}) => {
  const at = Date.now();
  const sessionId = crypto.randomUUID();
  const guest = {
    sessionId,
    id: "active-guest",
    state: "running",
    writer: true,
    busy: false,
    scoped: true,
    uncertain: true,
    lastUsedAt: at - 3600000,
    retentionSeconds: 7200,
    dueAt: at - 1000,
    observedAt: at - 1000,
    pending: null,
  };
  const locked = {
    ...guest,
    sessionId: crypto.randomUUID(),
    id: "busy-guest",
    busy: true,
    uncertain: false,
  };
  const unscoped = {
    ...guest,
    sessionId: crypto.randomUUID(),
    id: "unscoped-guest",
    writer: false,
    scoped: false,
  };
  let pending = false,
    released = false;
  const calls: string[] = [];
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/v1/dashboard") {
      const items = [
        locked,
        unscoped,
        ...(released ? [] : [{ ...guest, pending: pending ? "destroy" : null }]),
      ];
      return route.fulfill({
        json: {
          actor: { tenantId: "test", ownerId: "owner" },
          at,
          hours: "24",
          resources: { active: 0, preparing: 0, queued: 0, globalFull: false, ownerLimit: 1 },
          nodes: [],
          buckets: [{ succeeded: 0, failed: 0, interrupted: 0, cancelled: 0 }],
          p95Ms: null,
          tokens: 0,
          metered: 0,
          incidents: [],
          live: [],
          sandboxes: {
            running: items.length,
            paused: 0,
            uncertain: items.length - 1,
            total: items.length,
            items,
          },
        },
      });
    }
    if (url.pathname !== `/v1/sessions/${sessionId}/sandbox`) return route.abort();
    calls.push(request.method());
    if (request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ action: "destroy", id: guest.id });
      pending = true;
      return route.abort("failed");
    }
    released = true;
    return route.fulfill({
      json: {
        id: guest.id,
        state: "released",
        activeMs: 100,
        busy: false,
        idleSeconds: 1800,
        retentionSeconds: 7200,
      },
    });
  });
  await page.goto("/dashboard");
  const panel = page.getByRole("region", { name: "我的云沙箱" });
  const wanted = panel.locator(".guest").filter({ hasText: guest.id });
  await expect(wanted).toContainText("写入者未释放");
  await expect(wanted).toContainText("已到期 · 待休眠");
  await expect(wanted.getByRole("link")).toHaveAttribute("href", `/c/${sessionId}`);
  await expect(
    panel.locator(".guest").filter({ hasText: locked.id }).getByRole("button", { name: "释放" }),
  ).toBeDisabled();
  await expect(
    panel.locator(".guest").filter({ hasText: unscoped.id }).getByRole("button", { name: "释放" }),
  ).toHaveCount(0);
  const release = wanted.getByRole("button", { name: "释放", exact: true });
  await release.click();
  await expect(wanted).toContainText("释放 active-guest 将停止所有进程");
  await wanted.getByRole("button", { name: "取消" }).click();
  expect(calls).toEqual([]);
  await page.setViewportSize({ width: 375, height: 812 });
  await release.click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await wanted.getByRole("button", { name: "确认释放" }).click();
  await expect(panel.getByRole("status")).toContainText("释放结果未确认");
  await expect(wanted).toContainText("释放未确认");
  await expect(release).toHaveCount(0);
  expect(calls).toEqual(["POST"]);
  await wanted.getByRole("button", { name: "核对状态" }).click();
  await expect(wanted).toHaveCount(0);
  await expect(panel.getByRole("status")).toContainText("active-guest 已释放");
  expect(calls).toEqual(["POST", "GET"]);
});
