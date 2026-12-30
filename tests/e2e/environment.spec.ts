import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("shows the environment version and preserves an unknown installation outcome on refresh", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const target = { model: "test", ref: "b".repeat(64), sandbox: true };
  const run = {
    id: crypto.randomUUID(),
    sessionId,
    started: Date.now(),
    finished: Date.now(),
    text: "准备报表",
    answer: "",
    sequence: 2,
    status: "FAILED",
    failure: "environment_unknown",
    steps: [
      {
        id: crypto.randomUUID(),
        tool: "environment",
        status: "failed",
        name: "reports@1",
        environment: { stage: "prepare", state: "unknown", digest: "c".repeat(64) },
      },
    ],
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: run.text, target }] });
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [run] });
    return route.abort();
  });
  await page.goto(`/c/${sessionId}`);
  await expect(page.getByText("准备环境 reports@1", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("结果未确认，请先核对实例", { exact: true })).toBeVisible();
  await expect(page.getByText(/不要重复安装/)).toBeVisible();
});
