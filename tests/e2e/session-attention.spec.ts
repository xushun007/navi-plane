import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("only acknowledges a loaded result, keeps failed loads unread and observes background changes", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  let latest = { id: crypto.randomUUID(), status: "RUNNING" };
  let fail = true;
  const previous = {
    id: crypto.randomUUID(),
    title: "历史",
    target: null,
    latest: { id: crypto.randomUUID(), status: "SUCCEEDED" },
  };
  await page.clock.install();
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: [{ id: sessionId, title: "部署", target: null, latest }, previous],
      });
    if (path === `/v1/sessions/${sessionId}/runs`) {
      if (fail) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: [
          {
            ...latest,
            sessionId,
            started: 1,
            finished: 2,
            sequence: 2,
            text: "测试",
            answer: "部署完成",
          },
        ],
      });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  const nav = page.getByRole("navigation");
  const unread = nav.getByLabel("已完成，未读");
  await expect(nav.getByLabel("执行中")).toBeVisible();
  await expect(unread).toHaveCount(0);
  latest.status = "SUCCEEDED";
  await page.clock.fastForward(16000);
  await expect(unread).toBeVisible();
  await nav.getByText("部署").click();
  await expect(page.getByText("会话加载失败")).toBeVisible();
  await expect(unread).toBeVisible();
  fail = false;
  await page.addInitScript(() =>
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }),
  );
  await page.reload();
  await expect(page.getByText("部署完成")).toBeVisible();
  await expect(unread).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(unread).toHaveCount(0);
  await page.goto("/");
  await expect(nav.getByText("部署")).toBeVisible();
  await expect(unread).toHaveCount(0);
  latest = { id: crypto.randomUUID(), status: "FAILED" };
  await page.clock.fastForward(16000);
  await expect(nav.getByLabel("需处理")).toBeVisible();
  latest = { id: crypto.randomUUID(), status: "CANCELLED" };
  await page.clock.fastForward(16000);
  await expect(nav.getByLabel("需处理")).toHaveCount(0);
  await expect(unread).toHaveCount(0);
});
