import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("selects an agent by version, preserves the binding and blocks unavailable versions", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const target = { model: "default", ref: "a".repeat(64) };
  const sandbox = { ...target, sandbox: true, ref: "d".repeat(64) };
  const cloud = { ...sandbox, ref: "e".repeat(64), cloud: { allowInternet: false } };
  const limited = {
    ...cloud,
    ref: "f".repeat(64),
    cloud: { allowInternet: false, allowedDomains: ["pypi.org"] },
  };
  const agent = { id: "writer", name: "文案助手", description: "精简文字并整理要点", tools: [] };
  const selected = { model: "model-b", ref: "b".repeat(64), agent };
  const next = { ...selected, ref: "c".repeat(64) };
  const run = {
    id: crypto.randomUUID(),
    sessionId,
    text: "调整措辞",
    answer: "已调整",
    status: "SUCCEEDED",
    started: 1,
    finished: 2,
    sequence: 2,
  };
  const posts: unknown[] = [];
  let agents = [selected, next];
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities")
      return route.fulfill({
        json: { target, defaults: [sandbox, target, limited, cloud], agents },
      });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: posts.length ? [{ id: sessionId, target: selected, title: "测试" }] : [],
      });
    if (path === "/v1/runs") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: run });
    }
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [run] });
    return route.abort();
  });
  await page.goto("/");
  const picker = page.getByRole("combobox", { name: "选择 Agent" });
  await expect(picker.locator("option")).toHaveText(["通用助手", agent.name]);
  await expect(page.getByText("default · 无沙箱")).toBeVisible();
  await page.getByRole("button", { name: "整理思路" }).click();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue(/三个简短的问题/);
  expect(posts).toHaveLength(0);
  const settings = page.getByRole("button", { name: "高级设置", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Harness")).toHaveValue("Claude Agent SDK");
  await expect(dialog.getByLabel("模型")).toBeDisabled();
  await dialog.getByLabel("沙箱").selectOption("虚拟 Bash");
  await expect(dialog.getByLabel("网络策略")).toBeDisabled();
  await dialog.getByLabel("沙箱").selectOption("云端 Linux");
  await expect(dialog.getByLabel("网络策略")).toHaveValue("禁止公网");
  await dialog.getByLabel("网络策略").selectOption("限定联网");
  await expect(dialog.getByText(/pypi.org/)).toBeVisible();
  await dialog.getByRole("button", { name: "应用" }).click();
  await expect(page.getByText(/default · 云端 Linux · 限定联网/)).toBeVisible();
  await expect(page.getByText(/会向云端发送工作区/)).toBeVisible();
  await picker.selectOption(agent.id);
  await settings.click();
  await dialog.getByLabel("配置版本").selectOption(next.ref);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(agent.description)).toBeVisible();
  await expect(page.getByText(/model-b · 无沙箱 · 仅文本回复/)).toBeVisible();
  await page.getByRole("textbox", { name: "输入消息" }).fill(run.text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByText(run.answer, { exact: true })).toBeVisible();
  await expect(picker).toHaveCount(0);
  expect(posts).toEqual([{ ref: selected.ref, text: run.text, files: [] }]);
  await page.reload();
  await expect(page.locator(".agent-name")).toHaveText(agent.name);
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEnabled();
  agents = [next];
  await page.reload();
  await expect(page.getByText(/当前版本不可用/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeDisabled();
  await expect(page.getByText(run.answer, { exact: true })).toBeVisible();
});

test("blocks new sessions without a configured target", async ({ page }) => {
  await page.route("**/v1/capabilities", (route) =>
    route.fulfill({ json: { target: null, agents: [] } }),
  );
  await page.goto("/");
  await expect(page.getByText(/暂无可用模型/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeDisabled();
  await expect(page.getByText("演示 Agent")).toHaveCount(0);
});

test("selects a named-only cloud agent on mobile and sends its exact network binding", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 700 });
  const agent = { id: "work", name: "Bash 工作台", description: "虚拟 Bash", tools: ["bash"] };
  const local = { model: "deepseek", agent, ref: "a".repeat(64) };
  const locked = { ...local, ref: "b".repeat(64), cloud: { allowInternet: false } };
  const online = {
    ...local,
    ref: "c".repeat(64),
    cloud: { allowInternet: false, allowedDomains: ["registry.npmjs.org"] },
  };
  await page.route("**/v1/capabilities", (route) =>
    route.fulfill({ json: { target: null, agents: [online, locked, local] } }),
  );
  await page.route("**/v1/runs", (route) => route.fulfill({ status: 503 }));
  await page.goto("/");
  await expect(page.getByRole("combobox", { name: "选择 Agent" }).locator("option")).toHaveText([
    agent.name,
  ]);
  await expect(page.getByText("deepseek · 虚拟 Bash")).toBeVisible();
  const settings = page.getByRole("button", { name: "高级设置", exact: true });
  await settings.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("沙箱").selectOption("云端 Linux");
  await dialog.getByLabel("网络策略").selectOption("限定联网");
  await expect(dialog.getByText(/registry.npmjs.org/)).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "应用" }).click();
  await expect(page.getByText("虚拟 Bash")).toHaveCount(0);
  await page.getByRole("textbox", { name: "输入消息" }).fill("test");
  const posted = page.waitForRequest("**/v1/runs");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  expect((await posted).postDataJSON().ref).toBe(online.ref);
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("test");
});
