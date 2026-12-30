import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("expands incident evidence without guessing historical sandbox or automatically visiting a trace", async ({
  page,
}) => {
  const runId = crypto.randomUUID(),
    sessionId = crypto.randomUUID(),
    runtimeId = crypto.randomUUID();
  const traceId = "f".repeat(32);
  const observedSandboxId = "original-sandbox",
    currentId = "active-sandbox";
  const at = Date.now();
  const requests: string[] = [];
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path !== "/v1/dashboard") return route.abort();
    const sample = {
      started: at - 3000,
      finished: at - 1000,
      sessionId,
      reason: "other",
      sessionSandbox: { id: currentId, state: "running" },
    };
    return route.fulfill({
      json: {
        actor: { tenantId: "test", ownerId: "me" },
        at,
        hours: "24",
        resources: { active: 0, preparing: 0, queued: 0, ownerLimit: 1, globalFull: false },
        nodes: [],
        buckets: [{ succeeded: 0, failed: 1, interrupted: 1, cancelled: 0 }],
        p95Ms: null,
        tokens: 0,
        metered: 0,
        live: [],
        incidents: [
          { ...sample, id: runId, runtimeId, observedSandboxId, traceId, status: "INTERRUPTED" },
          { ...sample, id: crypto.randomUUID(), status: "FAILED" },
        ],
      },
    });
  });
  await page.goto("/dashboard");
  const issue = page.locator(".incident").first();
  const button = issue.getByRole("button", { name: /诊断/ });
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  for (const value of [runId, sessionId, runtimeId, observedSandboxId])
    await expect(issue.getByText(value, { exact: true })).toBeVisible();
  await expect(issue.getByText(currentId, { exact: false })).toBeVisible();
  await expect(issue.getByText("执行结果未确认", { exact: false })).toBeVisible();
  await expect(issue.getByText(traceId, { exact: false })).toBeVisible();
  await expect(issue.getByRole("link", { name: "查看追踪" })).toHaveAttribute(
    "href",
    `/v1/runs/${runId}/trace`,
  );
  await expect(issue.getByRole("link", { name: "打开会话" })).toHaveAttribute(
    "href",
    `/c/${sessionId}`,
  );
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await button.click();
  const historical = page.locator(".incident").last();
  await historical.getByRole("button", { name: /诊断/ }).click();
  await expect(historical.getByText("无派发记录")).toBeVisible();
  await expect(
    historical.locator("dt").filter({ hasText: "本轮最后上报的沙箱" }).locator("+ dd"),
  ).toHaveText("未记录");
  await expect(historical.getByRole("link", { name: "查看追踪" })).toHaveCount(0);
  expect(requests).toEqual(["/v1/dashboard"]);
});
