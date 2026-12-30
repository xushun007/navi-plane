import { mkdir, readFile, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("manages versioned skills, checks MCP on demand without loading activity on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const skill = { name: "review-guide", description: "评审变更", version: "a".repeat(64) };
  const service = {
    name: "sample",
    tools: ["lookup", "post"],
    requireApproval: ["post"],
    version: "b".repeat(64),
  };
  const target = {
    model: "fixture",
    ref: "c".repeat(64),
    extensions: { skills: [skill], mcp: [service] },
  };
  let enabled = true;
  let checks = 0;
  let activityRequests = 0;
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
        return route.fulfill({
          json:
            ++checks === 2
              ? {
                  durationMs: 32,
                  connected: true,
                  inputs: [{ name: "lookup", parameters: [{ name: "term", required: true }] }],
                }
              : { durationMs: 10, connected: false, failure: "auth" },
        });
      case "/v1/capabilities/activity":
        activityRequests++;
        return route.abort();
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
  await center.getByRole("button", { name: "测试连接" }).click();
  await expect(center.getByRole("status")).toContainText("服务拒绝访问");
  await expect(center.getByText("逐次确认")).toBeVisible();
  await expect(center.getByText("直接调用")).toBeVisible();
  await center.getByRole("button", { name: "测试连接" }).click();
  await expect(center.getByRole("status")).toContainText("32 ms");
  await center.getByText("参数（1）").click();
  await expect(center.getByText("term")).toBeVisible();
  await expect(center.getByText(/必填/)).toBeVisible();
  await center.getByText("内置工具").click();
  await expect(center.getByText("save_file")).toBeVisible();
  await expect(center.getByText("TodoWrite", { exact: true })).toBeVisible();
  await expect(center).toContainText("追加指令 · 原生续接 · 思考文本 · 用量统计");
  await expect(center.getByText("Skill", { exact: true })).toHaveCount(0);
  await expect(center.getByText("运行记录")).toHaveCount(0);
  expect(activityRequests).toBe(0);
  expect(await center.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "关闭侧栏" }).click({ position: { x: 340, y: 100 } });
  await page.getByRole("textbox", { name: "输入消息" }).fill("/rev");
  await expect(page.getByRole("button", { name: /review-guide/ })).toHaveCount(0);
});

test("previews a static GitHub skill before confirming its pinned version and rolling back", async ({
  page,
}) => {
  const target = { model: "fixture", ref: "e".repeat(64) };
  const versions = ["a", "b"].map((char) => ({
    id: crypto.randomUUID(),
    repo: "demo/skills",
    path: "guide/SKILL.md",
    commit: char.repeat(40),
    profile: { name: "guide", description: "Test guide", version: char.repeat(64) },
  }));
  let active = -1;
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case "/v1/me":
        return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
      case "/v1/sessions":
        return route.fulfill({ json: [] });
      case "/v1/capabilities":
        return route.fulfill({
          json: {
            target,
            personalSkills: active < 0 ? [] : [{ ...versions[active], active: true }],
          },
        });
      case "/v1/skills/preview": {
        const { id, ...revision } = versions[active + 1];
        return route.fulfill({ json: { ...revision, content: "<b>external text</b>" } });
      }
      case "/v1/skills/install": {
        const { id, ...revision } = versions[active + 1];
        expect(request.postDataJSON()).toEqual({
          ...revision,
          previous: versions[active]?.id ?? null,
        });
        active++;
        return route.fulfill({ json: { ...versions[active], active: true } });
      }
      case "/v1/skills":
        return route.fulfill({ json: versions.map((v, i) => ({ ...v, active: i === active })) });
      case "/v1/skills/activate":
        expect(request.postDataJSON()).toEqual({ id: versions[0].id, previous: versions[1].id });
        active = 0;
        return route.fulfill({ json: { ...versions[0], active: true } });
      default:
        return route.abort();
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "能力中心" }).click();
  const panel = page.getByRole("dialog", { name: "能力中心" });
  await panel.getByText("从 GitHub 安装").click();
  await panel.getByLabel("公开仓库").fill("demo/skills");
  await panel.getByLabel("技能路径").fill("../SKILL.md");
  await panel.getByText("检查并预览").click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel.getByLabel("技能路径").fill("guide/SKILL.md");
  await panel.getByText("检查并预览").click();
  await expect(panel.locator("pre")).toHaveText("<b>external text</b>");
  expect(active).toBe(-1);
  await panel.getByText("确认安装").click();
  await panel.locator(".personal-skills summary").click();
  await panel.getByText("检查更新").click();
  await panel.getByText("检查并预览").click();
  await panel.getByText("确认升级").click();
  await expect(panel.locator(".personal-skills summary")).toContainText("bbbbbbbbbb");
  await panel.locator(".personal-skills summary").click();
  await panel.getByText("版本历史").click();
  page.once("dialog", (dialog) => dialog.accept());
  await panel.getByText("回滚").click();
  await expect(panel.locator(".personal-skills summary")).toContainText("aaaaaaaaaa");
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "输入消息" }).fill("/guide");
  await expect(page.getByRole("button", { name: /\/guide/ })).toBeVisible();
});

for (const mode of ["file", "directory"]) {
  test(`previews a local ${mode} and exports the installed version`, async ({ page }, info) => {
    const content = "---\nname: portable\ndescription: Local\n---\nReview this text";
    const asset = { path: "references/guide.md", content: "offline reference" };
    const source = {
      repo: "local",
      path: "SKILL.md",
      content,
      ...(mode === "directory" && { assets: [asset] }),
    };
    const commit = "c".repeat(64);
    const profile = { name: "portable", description: "Local", version: commit };
    const record = {
      id: crypto.randomUUID(),
      repo: "local",
      path: "SKILL.md",
      profile,
      commit,
      active: true,
    };
    let installed = false;
    await page.route("**/v1/**", (route) => {
      const req = route.request();
      switch (new URL(req.url()).pathname) {
        case "/v1/me":
          return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
        case "/v1/sessions":
          return route.fulfill({ json: [] });
        case "/v1/capabilities":
          return route.fulfill({
            json: {
              skillPackages: true,
              target: { model: "fixture", ref: "e".repeat(64) },
              ...(installed && { personalSkills: [record] }),
            },
          });
        case `/v1/skills/${record.id}`:
          return route.fulfill({ json: { ...source, profile, commit } });
        case "/v1/skills/preview":
          expect(req.postDataJSON()).toEqual(source);
          return route.fulfill({ json: { ...source, profile, commit } });
        case "/v1/skills/install":
          expect(req.postDataJSON()).toEqual({ ...source, profile, commit, previous: null });
          installed = true;
          return route.fulfill({ json: record });
        default:
          return route.abort();
      }
    });
    await page.goto("/");
    await page.getByRole("button", { name: "能力中心" }).click();
    const panel = page.getByRole("dialog", { name: "能力中心" });
    await panel.getByText("从文件安装").click();
    const input = panel.locator('input[type="file"]');
    const file = { name: "SKILL.md", mimeType: "text/markdown", buffer: Buffer.from(content) };
    await input.setInputFiles({ ...file, name: "OTHER.md" });
    await panel.getByText("检查并预览").click();
    await expect(panel.getByRole("alert")).toContainText("64 KiB");
    if (mode === "directory") {
      await panel.getByLabel("选择整个技能目录").check();
      await mkdir(info.outputPath("portable/references"), { recursive: true });
      await writeFile(info.outputPath("portable/SKILL.md"), content);
      await writeFile(info.outputPath("portable/references/guide.md"), asset.content);
      await input.setInputFiles(info.outputPath("portable"));
    } else await input.setInputFiles(file);
    await panel.getByText("检查并预览").click();
    await expect(panel.locator("pre").first()).toContainText("Review this text");
    expect(installed).toBe(false);
    await panel.getByText("确认安装").click();
    await panel.locator(".personal-skills summary").click();
    await expect(panel.getByText("上传新版本")).toBeVisible();
    await panel.getByText("查看内容").click();
    const pending = page.waitForEvent("download");
    await panel.getByRole("link", { name: "下载技能 ZIP" }).click();
    const zip = unzipSync(await readFile(await (await pending).path()));
    expect(strFromU8(zip["SKILL.md"])).toBe(content);
    if (mode === "directory") expect(strFromU8(zip[asset.path])).toBe(asset.content);
  });
}

test("searches the public registry only on demand and exports compatible HTTP metadata without activating tools", async ({
  page,
}) => {
  let count = 0;
  await page.route("**/v1/**", (route) => {
    const req = route.request();
    switch (new URL(req.url()).pathname) {
      case "/v1/me":
        return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
      case "/v1/sessions":
        return route.fulfill({ json: [] });
      case "/v1/capabilities":
        return route.fulfill({
          json: { registrySearch: true, target: { model: "fixture", ref: "a".repeat(64) } },
        });
      case "/v1/capabilities/registry": {
        count++;
        const body = req.postDataJSON();
        expect(body.search).toBe("example");
        if (count === 1) return route.fulfill({ status: 503 });
        if (count === 2)
          return route.fulfill({
            json: {
              servers: [
                {
                  name: "org/example",
                  version: "2",
                  description: "one",
                  endpoints: ["https://tools.example.org/mcp"],
                },
              ],
              next: "abc",
            },
          });
        expect(body.cursor).toBe("abc");
        return route.fulfill({
          json: {
            servers: [{ name: "org/other", version: "1", description: "two", endpoints: [] }],
          },
        });
      }
      default:
        return route.abort();
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "能力中心" }).click();
  const panel = page.getByRole("dialog", { name: "能力中心" });
  await panel.getByText("MCP 服务", { exact: true }).click();
  await panel.getByText(/发现服务/).click();
  expect(count).toBe(0);
  await panel.getByLabel("搜索 MCP 服务").fill("example");
  await panel.getByRole("button", { name: "搜索" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel.getByRole("button", { name: "搜索" }).click();
  await panel.getByText("https://tools.example.org/mcp", { exact: true }).click();
  await expect(panel.locator("pre")).toContainText("mcpServers");
  await panel.getByText("加载更多").click();
  await expect(panel.getByText("org/other")).toBeVisible();
  await panel.getByLabel(/仅显示提供/).check();
  await expect(panel.getByText("org/other")).toHaveCount(0);
  expect(count).toBe(3);
});

test("recovers from no assistants and explains personal skill scope", async ({ page }) => {
  let ready = false;
  await page.route("**/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const json =
      path === "/v1/me"
        ? { tenantId: "local", ownerId: "local" }
        : path === "/v1/capabilities"
          ? { target: ready ? { model: "fixture", ref: "c".repeat(64) } : null }
          : [];
    return route.fulfill({ json });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "能力中心" }).click();
  const dialog = page.getByRole("dialog", { name: "能力中心" });
  await expect(dialog.getByText("暂无可用助手")).toBeVisible();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  ready = true;
  await dialog.getByRole("button", { name: "刷新能力配置" }).click();
  await expect(dialog.getByText(/输入 \/ 选择个人技能/)).toBeVisible();
  await dialog.getByRole("button", { name: "MCP 服务" }).click();
  await expect(dialog.getByText(/调用外部工具/)).toBeVisible();
});
