import { expect, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("selects an agent by version, preserves the binding and blocks unavailable versions", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const target = { model: "default", ref: "a".repeat(64) };
  const sandbox = { ...target, sandbox: true, ref: "d".repeat(64) };
  const cloud = { ...sandbox, ref: "e".repeat(64), cloud: { allowInternet: false } };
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
      return route.fulfill({ json: { target, defaults: [target, sandbox, cloud], agents } });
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
  const picker = page.getByRole("combobox", { name: "选择模型" });
  await expect(picker).toHaveValue("fake");
  await picker.selectOption(sandbox.ref);
  await expect(page.getByText(/会话沙箱/)).toBeVisible();
  await picker.selectOption(cloud.ref);
  await expect(page.getByText(/云端 Linux · 已禁用公网访问/)).toBeVisible();
  await expect(page.getByText(/会向云端发送工作区/)).toBeVisible();
  await picker.selectOption(target.ref);
  await expect(page.getByText(/会话沙箱/)).toHaveCount(0);
  await expect(picker).toHaveValue(target.ref);
  await picker.selectOption(selected.ref);
  await expect(page.getByText(agent.description)).toBeVisible();
  await expect(page.getByText(/model-b · 仅文本回复/)).toBeVisible();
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
