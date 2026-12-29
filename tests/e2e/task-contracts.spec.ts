import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
for (const valid of [false, true]) {
  test(`task result validation controls final delivery (valid=${valid})`, async ({ page }) => {
    const sessionId = crypto.randomUUID(),
      runId = crypto.randomUUID();
    const task = {
      id: crypto.randomUUID(),
      spec: {
        goal: "核对清单",
        inputVersion: "1",
        deliverable: "报告",
        criteria: "核对",
        resultSchema: {
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
          additionalProperties: false,
        },
      },
      sessionId,
      workspaceId: null,
      revision: 1,
      stage: 1,
      dueAt: null,
      dispatchError: null,
      prerequisites: [],
      status: "REVIEW",
      updated: "today",
      count: 1,
      cancellation: null,
      budget: { tokens: 0, amount: 0, reason: null },
      outputs: [],
      advice: [],
      attempts: [
        {
          id: runId,
          started: Date.now(),
          status: "SUCCEEDED",
          stage: 1,
          scheduled: false,
          verification: null,
          instruction: "核对",
          decision: null,
          note: null,
          reviewedAt: null,
          outputs: [],
        },
      ],
      result: valid
        ? { runId, status: "valid", value: { verdict: "revise" } }
        : { runId, status: "invalid", reason: "SCHEMA_MISMATCH" },
    };
    await page.route("**/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/v1/me")
        return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
      if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
      if (path === "/v1/sessions") return route.fulfill({ json: [] });
      if (path === "/v1/tasks") return route.fulfill({ json: { items: [task], more: false } });
      if (path === `/v1/tasks/${task.id}`) return route.fulfill({ json: task });
      return route.abort();
    });
    await page.goto("/");
    await page.getByRole("button", { name: "任务中心" }).click();
    await page.getByText("核对清单", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "任务中心" });
    await dialog.getByPlaceholder(/说明验收依据/).fill("核对字段");
    const accept = dialog.getByRole("button", { name: "验收通过并交付" });
    if (valid) {
      await dialog.getByText("结构化结果 · 格式已通过").click();
      await expect(dialog.getByText(/revise/)).toBeVisible();
      await expect(accept).toBeEnabled();
    } else {
      await expect(dialog.getByText(/字段或类型与约定不符/)).toBeVisible();
      await expect(accept).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "退回修改" })).toBeEnabled();
    }
  });
}
