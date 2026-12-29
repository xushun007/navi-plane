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
  const picker = page.getByRole("button", { name: "通用助手" });
  await expect(picker).toBeVisible();
  await expect(page.getByText("无沙箱", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "执行详情" })).toHaveCount(0);
  await page.getByRole("button", { name: "整理思路" }).click();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue(/三个简短的问题/);
  expect(posts).toHaveLength(0);
  await picker.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByText(agent.description)).toBeVisible();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await dialog.getByText("高级设置").click();
  await expect(dialog.getByRole("combobox")).toHaveCount(1);
  await dialog.getByLabel("运行环境").selectOption("虚拟 Bash");
  await expect(dialog.getByLabel("联网权限")).toHaveCount(0);
  await dialog.getByLabel("运行环境").selectOption("云端 Linux");
  await expect(dialog.getByLabel("联网权限")).toHaveValue("禁止公网");
  await dialog.getByLabel("联网权限").selectOption("限定联网");
  await expect(dialog.getByText(/pypi.org/)).toBeVisible();
  await dialog.getByRole("button", { name: "应用" }).click();
  await expect(page.getByText(/default · 云端 Linux · 限定联网/)).toBeVisible();
  await expect(page.locator("footer")).toContainText("会向云端发送工作区");
  await picker.click();
  await dialog.getByRole("radio", { name: /文案助手/ }).check();
  await dialog.getByRole("button", { name: "应用" }).click();
  await page.getByRole("button", { name: agent.name }).click();
  await dialog.getByText("高级设置").click();
  await dialog.getByLabel("配置版本").selectOption(next.ref);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: agent.name })).toBeVisible();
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
  await page.getByRole("button", { name: agent.name }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByText("高级设置").click();
  await dialog.getByLabel("运行环境").selectOption("云端 Linux");
  await dialog.getByLabel("联网权限").selectOption("限定联网");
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

test("keeps capability details out of drafts and preserves the chosen version in saved sessions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const sessionId = crypto.randomUUID();
  const agent = { id: "planner", name: "规划助手", description: "整理清单", tools: [] };
  const basic = { model: "test", ref: "a".repeat(64), agent };
  const skill = {
    name: "release-notes",
    description: "整理本次发布的变更",
    version: "b".repeat(64),
  };
  const server = {
    name: "catalog",
    tools: ["lookup", "list"],
    requireApproval: ["lookup"],
    toolSearch: true,
    version: "c".repeat(64),
  };
  const bound = {
    ...basic,
    ref: "d".repeat(64),
    agent: { ...agent, skills: [skill], mcp: [server] },
  };
  const current = {
    id: crypto.randomUUID(),
    sessionId,
    text: "整理发布内容",
    answer: "请重试查询",
    status: "SUCCEEDED",
    sequence: 4,
    started: 1,
    finished: 2,
    steps: [
      { id: crypto.randomUUID(), tool: "skill", name: skill.name, status: "success" },
      { id: crypto.randomUUID(), tool: "mcp", name: "catalog.lookup", status: "failed" },
    ],
  };
  let sent = false;
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities")
      return route.fulfill({ json: { target: null, agents: sent ? [basic] : [basic, bound] } });
    if (path === "/v1/sessions")
      return route.fulfill({
        json: sent ? [{ id: sessionId, title: "历史会话", target: bound }] : [],
      });
    if (path === "/v1/runs") {
      sent = true;
      return route.fulfill({ json: current });
    }
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [current] });
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: agent.name }).click();
  const settings = page.getByRole("dialog");
  const capabilities = page.getByRole("region", { name: "绑定能力" });
  await expect(settings.getByText("绑定能力")).toHaveCount(0);
  await settings.getByText("高级设置").click();
  await settings.getByLabel("配置版本").selectOption(bound.ref);
  await expect(settings.getByText(skill.description)).toHaveCount(0);
  expect(await settings.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(true);
  await settings.getByRole("button", { name: "应用" }).click();
  await expect(page.locator(".agent-info")).toHaveCount(0);
  await page.getByRole("textbox", { name: "输入消息" }).fill(current.text);
  const submitted = page.waitForRequest("**/v1/runs");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  expect((await submitted).postDataJSON()).toEqual({
    ref: bound.ref,
    text: current.text,
    files: [],
  });
  await expect(page.getByText(current.answer, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/当前版本不可用/)).toBeVisible();
  await expect(page.getByText("加载技能 release-notes")).toBeVisible();
  const entry = page.locator(".steps li").filter({ hasText: "调用 MCP 工具 catalog.lookup" });
  await expect(entry).toContainText("失败");
  await page.getByRole("button", { name: "执行详情" }).click();
  await expect(capabilities).toContainText("逐次确认");
  for (const version of [skill.version, server.version]) {
    await capabilities.getByText(`版本 ${version.slice(0, 8)}`).click();
    await expect(capabilities.getByText(version, { exact: true })).toBeVisible();
  }
  await expect(capabilities.locator("code")).toHaveText([`/${skill.name}`, ...server.tools]);
  expect(await capabilities.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(true);
});

test("offers the default assistant's slash skills without switching roles", async ({ page }) => {
  const target = {
    model: "default",
    ref: "a".repeat(64),
    extensions: {
      skills: [{ name: "review-guide", description: "检查方案风险", version: "b".repeat(64) }],
    },
  };
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities")
      return route.fulfill({
        json: {
          target,
          personalSkills: [
            {
              repo: "local",
              path: "SKILL.md",
              id: crypto.randomUUID(),
              active: true,
              commit: "d".repeat(64),
              hasAssets: true,
              profile: { name: "sample-kit", version: "d".repeat(64), description: "个人资源测试" },
            },
          ],
        },
      });
    if (path === "/v1/sessions") return route.fulfill({ json: [] });
    return route.abort();
  });
  await page.goto("/");
  await expect(page.locator(".agent-name")).toHaveText("通用助手");
  await expect(page.getByRole("button", { name: "通用助手" })).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "输入消息" });
  await input.fill("/sample");
  await expect(page.getByRole("button", { name: /sample-kit/ })).toBeVisible();
  await input.fill("/rev");
  await page.getByRole("button", { name: /review-guide/ }).click();
  await expect(input).toHaveValue("/review-guide ");
  await expect(input).toBeFocused();
  await expect(page.getByRole("group", { name: "可用技能" })).toHaveCount(0);
  await input.fill("/other");
  await expect(page.getByText("当前会话没有匹配的技能")).toBeVisible();
});

test("explains six assistants without exposing technical settings on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const target = { model: "default", ref: "a".repeat(64) };
  const agents = Array.from({ length: 5 }, (_, i) => ({
    model: "default",
    ref: String(i).repeat(64),
    agent: {
      id: `agent-${i}`,
      name: `助手 ${i}`,
      description: `整理第 ${i} 类材料`,
      tools: [],
    },
  }));
  await page.route("**/v1/capabilities", (route) => route.fulfill({ json: { target, agents } }));
  await page.goto("/");
  await page.getByRole("button", { name: "通用助手" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(6);
  await expect(dialog.getByText("高级设置")).toHaveCount(0);
  await dialog.getByText("整理第 4 类材料").click();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "应用" }).click();
  await expect(page.getByRole("button", { name: "助手 4" })).toBeVisible();
});
