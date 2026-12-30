import { expect, type Page, test } from "@playwright/test";
import type { WorkspaceInfo } from "../../packages/protocol/src/public.ts";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function workspace(page: Page, running = false, info?: WorkspaceInfo, extra = 0) {
  const sessionId = info?.sessionId ?? crypto.randomUUID();
  const id = crypto.randomUUID();
  const target = { model: "workspace-test", ref: "a".repeat(64), sandbox: true };
  const run = {
    id,
    sessionId,
    started: Date.now(),
    status: running ? "RUNNING" : "SUCCEEDED",
    finished: running ? null : Date.now(),
    text: "整理文档",
    sequence: 1,
    answer: "",
  };
  const files = new Map([
    ["src/说明.md", "# 原文\r\n"],
    [
      "src/App.tsx",
      'import React from "react"; export default function App(){return <h2>工作台</h2>}',
    ],
    ["data.bin", "\0abc"],
  ]);
  for (let i = 0; i < extra; i++) files.set(`src/sample${i}.txt`, `content ${i}`);
  let version = "a".repeat(64);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let empty = running;
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: run.text, target }] });
    if (path === `/v1/sessions/${sessionId}/runs`) return route.fulfill({ json: [run] });
    if (path === `/v1/runs/${id}/events`) {
      await gate;
      empty = false;
      version = "d".repeat(64);
      const event = {
        type: "tool.updated",
        steps: [{ id: crypto.randomUUID(), tool: "bash", status: "success" }],
        sequence: 2,
        runId: id,
      };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify(event)}\n\n`,
      });
    }
    const list = () =>
      route.fulfill({
        json: {
          workspace: info,
          version,
          running,
          entries: empty
            ? []
            : [
                { path: "src", kind: "directory", bytes: 0, text: false },
                ...Array.from(files, ([path, content]) => ({
                  path,
                  kind: "file",
                  bytes: Buffer.byteLength(content),
                  text: !content.includes("\0"),
                })),
              ],
        },
      });
    if (path.endsWith("/workspace")) return list();
    return route.abort();
  });
  await page.goto(`/c/${sessionId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  return {
    files,
    release,
    conflict: () => {
      version = "c".repeat(64);
    },
  };
}
test("workspace lists folders without requesting file contents", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.endsWith("/workspace/file")) requests.push(req.url());
  });
  const { files, conflict } = await workspace(page);
  const tree = page.getByRole("tree", { name: "工作区文件" });
  const folder = tree.getByText("src", { exact: true });
  const child = tree.getByText("说明.md", { exact: true });
  await expect(child).toBeVisible();
  await folder.click();
  await expect(child).toBeHidden();
  await folder.click();
  await child.click();
  await expect(page.getByRole("button", { name: /^(预览|下载文件|切换目录)$/ })).toHaveCount(0);
  files.delete("src/说明.md");
  files.set("src/新增.md", "new");
  conflict();
  await page.getByRole("button", { name: "刷新工作区" }).click();
  await expect(tree.getByText("新增.md")).toBeVisible();
  await expect(child).toHaveCount(0);
  expect(requests).toHaveLength(0);
});
test("refreshes a running directory on tool events and keeps it read-only", async ({ page }) => {
  const { release } = await workspace(page, true, {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: true,
    sessionId: crypto.randomUUID(),
  });
  await page.locator(".work-details > summary").click();
  await expect(page.getByRole("button", { name: "归档工作区" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "在此工作区新建对话" })).toBeDisabled();
  await page.locator(".work-details > summary").click();
  await expect(page.getByText(/工作区为空/)).toBeVisible();
  release();
  await expect(page.getByText("说明.md", { exact: true })).toBeVisible();
});
test("mobile keeps binary and source files in the same directory list", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await workspace(page);
  const tree = page.getByRole("tree", { name: "工作区文件" });
  await tree.getByText("data.bin").click();
  await tree.getByText("App.tsx").click();
  await expect(tree.getByText("说明.md")).toBeVisible();
  await expect(page.locator("iframe,.work-editor,[download]")).toHaveCount(0);
  expect(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("archive keeps the directory visible, refuses new runs and allows explicit resume", async ({
  page,
}) => {
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: false,
    sessionId: crypto.randomUUID(),
  };
  await workspace(page, false, info);
  const actions: string[] = [];
  await page.route(`**/v1/workspaces/${info.id}/*`, async (route) => {
    const req = route.request();
    expect(req.method()).toBe("POST");
    expect(req.postDataJSON()).toEqual({});
    const action = req.url().split("/").at(-1) ?? "";
    actions.push(action);
    info.status = action === "archive" ? "archived" : "active";
    await route.fulfill({ json: info });
  });
  const summary = page.locator(".work-details > summary");
  await expect(summary).toContainText("500 MiB · 4 / 100000 项");
  await summary.click();
  await expect(page.getByText(/单文件最多 2 MiB/)).toBeVisible();
  await expect(page.getByText("绑定 Git 仓库")).toHaveCount(0);
  await page.getByRole("button", { name: "归档工作区" }).click();
  await expect(summary).toContainText("已归档");
  await expect(page.getByRole("button", { name: "在此工作区新建对话" })).toHaveCount(0);
  await expect(page.getByText("说明.md", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭工作区" }).click();
  let posts = 0;
  await page.route("**/v1/sessions/*/runs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    await route.fulfill({ status: 409, json: { code: "WORKSPACE_ARCHIVED" } });
  });
  const input = page.getByRole("textbox", { name: "输入消息" });
  await input.fill("整理项目");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("工作区已归档");
  await expect(input).toHaveValue("整理项目");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await expect(summary).toContainText("已归档");
  await summary.click();
  await page.getByRole("button", { name: "恢复工作区" }).click();
  await expect(summary).toContainText("工作区管理");
  expect(actions).toEqual(["archive", "resume"]);
  expect(posts).toBe(1);
});

test("Git binding validates locally and reconciles after conflict or lost response without replay", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const info: WorkspaceInfo = { id: crypto.randomUUID(), status: "active", gitEligible: true };
  await workspace(page, false, info);
  const binding = {
    repo: "https://github.com/example/docs",
    branch: "feature/docs",
    baseCommit: "a".repeat(40),
  };
  let calls = 0;
  await page.route(`**/v1/workspaces/${info.id}/git`, async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual(binding);
    if (++calls === 1) return route.fulfill({ status: 409, json: {} });
    info.git = binding;
    return route.abort();
  });
  await page.locator(".work-details > summary").click();
  await page.getByText("绑定 Git 仓库", { exact: true }).click();
  await page.getByLabel("公开 GitHub 仓库").fill("https://example.com/invalid");
  await page.getByLabel("新工作分支").fill(binding.branch);
  await page.getByLabel("基准提交 SHA").fill(binding.baseCommit);
  await page.getByLabel(/绑定后不可更改/).check();
  const submit = page.getByRole("button", { name: "确认绑定" });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("请使用公开 GitHub");
  expect(calls).toBe(0);
  await page.getByLabel("公开 GitHub 仓库").fill(binding.repo);
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("工作区正在使用");
  await submit.click();
  await expect(page.getByText("已绑定 Git 仓库")).toBeVisible();
  await expect(page.getByText(binding.branch)).toBeVisible();
  await expect(page.getByText(binding.baseCommit)).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(calls).toBe(2);
});

test("large cloud directories page and search across all paths", async ({ page }) => {
  await workspace(
    page,
    false,
    { id: crypto.randomUUID(), status: "active", gitEligible: false },
    99996,
  );
  await expect(page.locator(".work-tree > *")).toHaveCount(100);
  await page.locator(".work-pages").getByRole("button", { name: "下一页" }).click();
  await expect(page.locator(".work-pages")).toContainText("2 / 1000");
  const search = page.getByRole("searchbox", { name: "搜索工作区路径" });
  await search.fill("missing");
  await expect(page.getByText("没有匹配的路径")).toBeVisible();
  await search.fill("sample99995.txt");
  await expect(page.locator(".work-tree .work-file")).toHaveText("src/sample99995.txt");
});

test("imports a published file by reference and keeps existing files intact", async ({ page }) => {
  const { files, conflict } = await workspace(page);
  const fileId = crypto.randomUUID();
  await page.route("**/v1/sessions/*/runs", async (route) => {
    const sessionId = new URL(route.request().url()).pathname.split("/")[3];
    await route.fulfill({
      json: [
        {
          id: crypto.randomUUID(),
          sessionId,
          started: 1,
          finished: 2,
          status: "SUCCEEDED",
          text: "make",
          answer: "ok",
          sequence: 1,
          files: [
            { id: fileId, name: "saved.html", kind: "output", bytes: 9, sha256: "a".repeat(64) },
          ],
        },
      ],
    });
  });
  let count = 0;
  await page.route("**/workspace/import", (route) => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({ fileId, version: (count ? "c" : "a").repeat(64) });
    if (count++) return route.fulfill({ status: 409, json: { code: "PATH_EXISTS" } });
    files.set("saved.html", "<p>ok</p>");
    conflict();
    return route.fulfill({ json: { version: "c".repeat(64) } });
  });
  await page.getByText("从本会话导入产物").click();
  const select = page.getByLabel("选择历史产物");
  const button = page.getByRole("button", { name: "导入工作区" });
  await select.selectOption(fileId);
  expect(count).toBe(0);
  await button.click();
  await expect(page.locator(".work-tree")).toContainText("saved.html");
  await expect(page.getByText("已复制到 /work/saved.html")).toBeVisible();
  await select.selectOption(fileId);
  await button.click();
  await expect(page.getByText(/已有同名文件/)).toBeVisible();
});

test("switches read-only roots without leaking previous content on volume failure", async ({
  page,
}) => {
  await workspace(page, false, {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: false,
    storage: "agenticfs",
  });
  let offline = false;
  await page.route("**/workspace/volume*", (route) => {
    if (offline) return route.fulfill({ status: 409, json: { code: "VOLUME_OFFLINE" } });
    const path = new URL(route.request().url()).searchParams.get("path");
    if (path === "notes.txt") return route.fulfill({ body: "unique volume marker" });
    return route.fulfill({
      json: {
        version: "a".repeat(64),
        running: false,
        skipped: 1,
        entries: [{ path: "notes.txt", kind: "file", text: true, bytes: 20 }],
      },
    });
  });
  await page.getByRole("button", { name: "持久卷", exact: true }).click();
  const note = page.getByText("notes.txt", { exact: true });
  await expect(note).toBeVisible();
  await expect(page.getByText(/已略过 1 项/)).toBeVisible();
  offline = true;
  await page.getByRole("button", { name: "刷新工作区" }).click();
  await expect(page.getByText(/持久卷当前离线/)).toBeVisible();
  await expect(note).toHaveCount(0);
  await page.getByRole("button", { name: "工作文件", exact: true }).click();
  await expect(page.getByText("说明.md", { exact: true })).toBeVisible();
});

test("shows one /work root for mounted targets and identifies offline copies", async ({ page }) => {
  const info = {
    id: crypto.randomUUID(),
    status: "active" as const,
    gitEligible: true,
    storage: "agenticfs" as const,
    workRoot: "volume" as const,
  };
  await workspace(page, false, info);
  await expect(page.getByRole("button", { name: "持久卷", exact: true })).toHaveCount(0);
  await expect(page.getByText("从本会话导入产物")).toHaveCount(0);
  await expect(page.getByText("说明.md", { exact: true })).toBeVisible();
  await page.route("**/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: info,
        volumeState: "snapshot",
        version: "f".repeat(64),
        running: false,
        entries: [],
      },
    }),
  );
  await page.getByRole("button", { name: "刷新工作区" }).click();
  await expect(page.getByText(/手动保存的只读副本/)).toBeVisible();
  await expect(page.locator(".work-tree")).toHaveCount(0);
});

test("browses a mounted volume without compute and clears stale paths after disconnect", async ({
  page,
}) => {
  const info = {
    id: crypto.randomUUID(),
    status: "active" as const,
    storage: "agenticfs" as const,
    workRoot: "volume" as const,
    gitEligible: false,
  };
  await workspace(page, false, info);
  let online = true;
  await page.route("**/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: info,
        volumeState: online ? "mounted" : "offline",
        version: (online ? "c" : "e").repeat(64),
        running: false,
        entries: online ? [{ path: "saved.md", kind: "file", bytes: 5, text: true }] : [],
      },
    }),
  );
  const refresh = page.getByRole("button", { name: "刷新工作区" });
  await refresh.click();
  await expect(page.getByText("saved.md", { exact: true })).toBeVisible();
  await expect(page.getByText(/只读浏览 AgenticFS/)).toBeVisible();
  await expect(page.getByText("从本会话导入产物")).toHaveCount(0);
  online = false;
  await refresh.click();
  await expect(page.getByText(/沙箱已离线/)).toBeVisible();
  await expect(page.locator(".work-tree")).toHaveCount(0);
});

test("uploads a local text file explicitly and never retries an uncertain write", async ({
  page,
}) => {
  const { files, conflict } = await workspace(page);
  let count = 0;
  await page.route("**/workspace/upload", (route) => {
    const data = route.request().postDataJSON();
    if (count++) return route.abort();
    expect(data).toEqual({ version: "a".repeat(64), name: "local.txt", content: "本地内容" });
    files.set(data.name, data.content);
    conflict();
    return route.fulfill({ json: { version: "c".repeat(64) } });
  });
  await page.getByText("上传本地文件").click();
  const pick = page.getByLabel("选择本地文件");
  const send = page.getByRole("button", { name: "上传到工作区" });
  await pick.setInputFiles({ name: "bad.txt", mimeType: "text/plain", buffer: Buffer.from([255]) });
  await send.click();
  await expect(page.getByText(/无法读取文件，请选择/)).toBeVisible();
  const file = { name: "local.txt", mimeType: "text/plain", buffer: Buffer.from("本地内容") };
  await pick.setInputFiles(file);
  expect(count).toBe(0);
  await send.click();
  await expect(page.locator(".work-tree")).toContainText("local.txt");
  await expect(page.getByText("已上传到 /work/local.txt")).toBeVisible();
  await pick.setInputFiles(file);
  await send.click();
  await expect(page.getByText(/上传结果未知/)).toBeVisible();
  await expect(send).toBeDisabled();
  expect(count).toBe(2);
});

test("compares parallel runs after a lost receipt and cancels only A", async ({ page }) => {
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: true,
    git: {
      repo: "https://github.com/example/demo",
      baseCommit: "b".repeat(40),
      branch: "original",
    },
  };
  await workspace(page, false, info);
  const task = (text: string) => ({
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    text,
    status: "RUNNING",
    branch: `navi/${text}`,
    answer: "",
    truncated: false,
  });
  const a = task("first"),
    b = task("second");
  let key = "";
  let sends = 0;
  await page.route(`**/workspaces/${info.id}/parallel`, (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      sends++;
      key = req.headers()["idempotency-key"];
      expect(req.postDataJSON()).toEqual({ a: "first", b: "second" });
      return route.abort();
    }
    return route.fulfill({ json: key ? [{ key, a, b }] : [] });
  });
  await page.route(`**/runs/${a.id}/cancel`, (route) => {
    a.status = "CANCELLED";
    b.status = "SUCCEEDED";
    b.answer = "second result";
    return route.fulfill({ json: { ok: true } });
  });
  await page
    .getByText(/工作区管理/)
    .first()
    .click();
  await page.getByText("并行任务与结果对比").click();
  await page.getByLabel("任务 A", { exact: true }).fill("first");
  await page.getByLabel("任务 B", { exact: true }).fill("second");
  await page.getByRole("button", { name: "提交两个任务" }).click();
  await page.getByRole("button", { name: "取消任务 A" }).click();
  await expect(page.getByText("任务 A · 已取消")).toBeVisible();
  await expect(page.getByText("second result")).toBeVisible();
  await expect(page.getByRole("link", { name: "打开会话 B" })).toHaveAttribute(
    "href",
    `/c/${b.sessionId}`,
  );
  expect(sends).toBe(1);
});

test("recovers an uncertain pair outside the latest page after reload without a second POST", async ({
  page,
}) => {
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: true,
    git: {
      repo: "https://github.com/example/demo",
      baseCommit: "b".repeat(40),
      branch: "original",
    },
  };
  await workspace(page, false, info);
  const slot = `navi:parallel:${info.id}`;
  let key = "";
  let visible = false;
  let posts = 0;
  const task = {
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    text: "first",
    status: "SUCCEEDED",
    branch: "navi/a",
    answer: "confirmed after reload",
    truncated: false,
  };
  await page.route(`**/workspaces/${info.id}/parallel`, (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      posts++;
      key = req.headers()["idempotency-key"];
      return route.abort();
    }
    return route.fulfill({
      json:
        visible && req.headers()["idempotency-key"] === key
          ? [{ key, a: task, b: { ...task, id: crypto.randomUUID(), answer: "peer" } }]
          : [],
    });
  });
  const open = async () => {
    await page
      .getByText(/工作区管理/)
      .first()
      .click();
    await page.getByText("并行任务与结果对比").click();
  };
  await open();
  await page.getByLabel("任务 A", { exact: true }).fill("first");
  await page.getByLabel("任务 B", { exact: true }).fill("second");
  await page.getByRole("button", { name: "提交两个任务" }).click();
  await expect(page.getByText(/提交结果未知/)).toBeVisible();
  expect(await page.evaluate((k) => sessionStorage.getItem(k), slot)).toBe(key);
  await page.reload();
  visible = true;
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await open();
  await expect(page.getByText("confirmed after reload")).toBeVisible();
  expect(await page.evaluate((k) => sessionStorage.getItem(k), slot)).toBeNull();
  expect(posts).toBe(1);
});

test("switches between independent conversations on one workspace without replaying a draft", async ({
  page,
}) => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: false,
    sessionId: first,
  };
  await workspace(page, false, info);
  const target = { model: "workspace-test", ref: "a".repeat(64), sandbox: true };
  const original = { id: first, title: "整理文档", target };
  const next = { id: second, title: "续用文件", target };
  await page.route("**/v1/sessions", (route) => route.fulfill({ json: [next, original] }));
  await page.route(`**/v1/sessions/${second}/runs`, (route) => route.fulfill({ json: [] }));
  let submissions = 0;
  await page.route(`**/v1/sessions/${first}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    submissions++;
    return route.fulfill({ status: 409, json: { code: "WORKSPACE_INACTIVE" } });
  });
  const requests: unknown[] = [];
  await page.route(`**/v1/workspaces/${info.id}/sessions`, (route) => {
    expect(route.request().method()).toBe("POST");
    requests.push(route.request().postDataJSON());
    info.sessionId = requests.length === 1 ? second : first;
    return route.fulfill({ json: info.sessionId === second ? next : original });
  });
  await page.locator(".work-details > summary").click();
  const create = page.getByRole("button", { name: "在此工作区新建对话" });
  await create.click();
  await expect(page).toHaveURL(`/c/${second}`);
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEnabled();
  await expect(page.getByRole("main").getByText("整理文档", { exact: true })).toHaveCount(0);
  await page.goto(`/c/${first}`);
  const input = page.getByRole("textbox", { name: "输入消息" });
  await input.fill("保留草稿");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("切回此对话");
  await page.getByRole("button", { name: "工作区", exact: true }).click();
  await expect(page.getByText("上传本地文件")).toHaveCount(0);
  await expect(page.getByText("从本会话导入产物")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "当前对话" })).toHaveAttribute(
    "href",
    `/c/${second}`,
  );
  await expect(page.getByText("说明.md", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "切回此对话" }).click();
  await expect(page.getByText("上传本地文件")).toBeVisible();
  await expect(page.getByText("从本会话导入产物")).toBeVisible();
  await expect(input).toHaveValue("保留草稿");
  expect(submissions).toBe(1);
  const requestId = expect.stringMatching(/^[a-f0-9-]{36}$/);
  expect(requests).toEqual([
    { fromSessionId: first, requestId },
    { fromSessionId: second, sessionId: first, requestId },
  ]);
});

test("warns before leaving scheduled tasks and allows cancellation", async ({ page }) => {
  const first = crypto.randomUUID();
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: false,
    sessionId: first,
  };
  await workspace(page, false, info);
  const impact = { count: 2, earliest: Date.now() + 600000 };
  let attempts = 0;
  await page.route(`**/v1/workspaces/${info.id}/sessions`, (route) => {
    attempts++;
    const body = route.request().postDataJSON();
    if (!body.acknowledged)
      return route.fulfill({ status: 409, json: { code: "SCHEDULED_TASKS", impact } });
    expect(body.acknowledged).toEqual(impact);
    return route.fulfill({ status: 409, json: { code: "SESSION_BUSY" } });
  });
  await page.locator(".work-details > summary").click();
  const create = page.getByRole("button", { name: "在此工作区新建对话" });
  await create.click();
  await expect(page.getByText(/当前对话有 2 个待调度任务/)).toBeVisible();
  await page.getByRole("button", { name: "取消切换" }).click();
  expect(attempts).toBe(1);
  await create.click();
  await page.getByRole("button", { name: "仍要切换" }).click();
  await expect(page.getByText(/工作区正在使用，请等待/)).toBeVisible();
  expect(attempts).toBe(3);
});

test("stale workspace switch refreshes the current conversation without a replay", async ({
  page,
}) => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const info: WorkspaceInfo = {
    id: crypto.randomUUID(),
    status: "active",
    gitEligible: false,
    sessionId: first,
  };
  await page.setViewportSize({ width: 375, height: 800 });
  await workspace(page, false, info);
  let posts = 0;
  await page.route(`**/v1/workspaces/${info.id}/sessions`, (route) => {
    posts++;
    info.sessionId = second;
    return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
  });
  await page.locator(".work-details > summary").click();
  await page.getByRole("button", { name: "在此工作区新建对话" }).click();
  await expect(page.getByRole("alert")).toContainText("工作区状态已变更");
  await expect(page.getByRole("link", { name: "当前对话" })).toHaveAttribute(
    "href",
    `/c/${second}`,
  );
  await expect(page.getByRole("button", { name: "切回此对话" })).toBeEnabled();
  await expect(page).toHaveURL(`/c/${first}`);
  expect(posts).toBe(1);
});
