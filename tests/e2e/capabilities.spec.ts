import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("manages versioned skills, checks MCP on demand and summarizes private activity on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const skill = { name: "review-guide", description: "评审变更", version: "a".repeat(64) };
  const service = { name: "sample", tools: ["lookup"], version: "b".repeat(64) };
  const target = {
    model: "fixture",
    ref: "c".repeat(64),
    extensions: { skills: [skill], mcp: [service] },
  };
  let enabled = true;
  let checks = 0;
  await page.route("**/v1/**", (route) => {
    const req = route.request();
    switch (new URL(req.url()).pathname) {
      case "/v1/me":
        return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
      case "/v1/sessions":
        return route.fulfill({ json: [] });
      case "/v1/capabilities":
        return route.fulfill({ json: { target, disabledSkills: enabled ? [] : [skill.version] } });
      case "/v1/capabilities/skill": {
        const body = req.postDataJSON();
        expect(body.version).toBe(skill.version);
        enabled = body.enabled;
        return route.fulfill({ json: body });
      }
      case "/v1/capabilities/check":
        expect(req.postDataJSON()).toEqual({ ref: target.ref, version: service.version });
        return route.fulfill({ json: { durationMs: 32, connected: ++checks === 2 } });
      case "/v1/capabilities/activity":
        return route.fulfill({
          json: ["success", "failed", "interrupted"].map((status, i) => ({
            id: crypto.randomUUID(),
            tool: "bash",
            name: null,
            status,
            exitCode: i === 1 ? 2 : null,
            time: Date.now(),
            durationMs: i === 2 ? null : 12,
          })),
        });
      default:
        return route.abort();
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "切换侧栏" }).click();
  await page.getByRole("button", { name: "能力中心" }).click();
  const center = page.getByRole("dialog", { name: "能力中心" });
  const toggle = center.getByRole("switch", { name: skill.name });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await center.getByRole("button", { name: "MCP 服务" }).click();
  await expect(center.getByText("lookup")).toBeVisible();
  expect(checks).toBe(0);
  await center.getByText("测试连接").click();
  await expect(center.getByRole("status")).toContainText("连接失败");
  await center.getByText("测试连接").click();
  await expect(center.getByRole("status")).toContainText("32 ms");
  await center.getByText("内置工具").click();
  await expect(center.getByText("save_file")).toBeVisible();
  await center.getByText("运行记录").click();
  await expect(center.getByText("50%")).toBeVisible();
  await expect(center.getByText(/退出码 2/)).toBeVisible();
  expect(await center.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "关闭侧栏" }).click({ position: { x: 340, y: 100 } });
  await page.getByRole("textbox", { name: "输入消息" }).fill("/rev");
  await expect(page.getByRole("button", { name: /review-guide/ })).toHaveCount(0);
});
