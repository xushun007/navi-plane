import { createHash, randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function setup(page: Page) {
  const sessionId = randomUUID();
  const target = { model: "local-fixture", ref: "b".repeat(64) };
  const sources = ["<h1>Original</h1>", "<h1>Saved</h1>", "<h1>Revision</h1>"];
  const files = sources.map((source) => ({
    id: randomUUID(),
    name: "report.html",
    kind: "output",
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
  }));
  const first = {
    id: randomUUID(),
    sessionId,
    text: "生成报告",
    answer: "初稿",
    started: 1,
    finished: 2,
    sequence: 2,
    status: "SUCCEEDED",
    files: [files[0]],
  };
  const history: unknown[] = [first];
  const posts: unknown[] = [];
  const keys: string[] = [];
  let count = 2;
  const path = `/v1/sessions/${sessionId}`;
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url()).pathname;
    if (url === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (url === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (url === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, target, title: "报告" }] });
    if (url === `${path}/runs`) {
      if (req.method() === "GET") return route.fulfill({ json: history });
      const data = req.postDataJSON();
      posts.push(data);
      keys.push(req.headers()["idempotency-key"]);
      if (data.artifact && data.artifact.baseId !== files[count - 1].id)
        return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
      const next = {
        ...first,
        id: randomUUID(),
        files: [],
        text: data.text,
        artifact: data.artifact,
        answer: "收到",
      };
      history.push(next);
      return route.fulfill({ json: next });
    }
    if (url === `${path}/files/${files[0].id}/versions`) {
      if (req.method() === "POST") {
        expect(req.postDataJSON()).toEqual({ baseId: files[count - 1].id, content: sources[2] });
        count++;
      }
      return route.fulfill({ json: files.slice(0, count) });
    }
    const index = files.findIndex((file) => url === `${path}/files/${file.id}`);
    if (index >= 0) return route.fulfill({ body: sources[index] });
    return route.abort();
  });
  await page.goto(`/#${sessionId}`);
  const preview = page.locator(".artifact-card button").first();
  await preview.click();
  await expect(page.getByLabel("文件版本")).toHaveValue("1");
  return {
    attach: page.getByRole("button", { name: "引用此版本" }),
    input: page.getByRole("textbox", { name: "输入消息" }),
    send: page.getByRole("button", { name: "发送", exact: true }),
    preview,
    posts,
    keys,
    files,
    sources,
    path,
    advance: () => count++,
  };
}

test("binds only an explicitly selected saved version and releases it after submission", async ({
  page,
}) => {
  const { attach, input, send, posts, files, path } = await setup(page);
  await input.fill("普通消息");
  await send.click();
  await expect(page.getByText("收到", { exact: true })).toBeVisible();
  expect(posts).toEqual([{ text: "普通消息", files: [] }]);
  await page.getByLabel("文件版本").selectOption("0");
  await expect(attach).toBeDisabled();
  await page.getByLabel("文件版本").selectOption("1");
  await attach.click();
  await expect(page.locator(".artifact-input")).toContainText("本轮引用 · report.html · v2");
  await input.fill("改写标题");
  await send.click();
  const receipt = page.getByRole("link", { name: "下载本轮引用的 HTML 版本" });
  await expect(receipt).toHaveAttribute("href", `${path}/files/${files[1].id}`);
  await expect(attach).toBeEnabled();
  expect(posts[1]).toEqual({
    text: "改写标题",
    files: [],
    artifact: { fileId: files[0].id, baseId: files[1].id },
  });
  await page.reload();
  await expect(receipt).toBeVisible();
});

test("keeps the chat draft and requires confirmation after saving a new version", async ({
  page,
}) => {
  const { attach, input, send, posts, files, sources } = await setup(page);
  await input.fill("仅修改颜色");
  await attach.click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.getByRole("dialog").locator(".cm-content[contenteditable=true]");
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText(sources[2]);
  await expect(send).toBeDisabled();
  await expect(page.locator(".artifact-input")).toContainText("草稿尚未保存");
  await page.getByRole("button", { name: "保存为新版" }).click();
  await expect(page.getByRole("button", { name: "更换引用" })).toBeEnabled();
  await expect(send).toBeDisabled();
  expect(posts).toHaveLength(0);
  await page.getByRole("button", { name: "更换引用" }).click();
  await expect(input).toHaveValue("仅修改颜色");
  await send.click();
  await expect(page.getByText("收到", { exact: true })).toBeVisible();
  expect(posts).toEqual([
    { text: "仅修改颜色", files: [], artifact: { fileId: files[0].id, baseId: files[2].id } },
  ]);
});

test("keeps text after a stale version response and lets mobile users remove the reference", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const { attach, input, send, posts, advance } = await setup(page);
  await page.getByRole("button", { name: "收起文件" }).click();
  await attach.click();
  await input.fill("更新");
  advance();
  await send.click();
  await expect(page.getByText(/引用的版本已过期/)).toBeVisible();
  await expect(input).toHaveValue("更新");
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "移除 HTML 引用" }).click();
  await send.click();
  await expect(page.getByText("收到", { exact: true })).toBeVisible();
  expect(posts[1]).toEqual({ text: "更新", files: [] });
});

test("reuses a submission key only for the same referenced version", async ({ page }) => {
  const { attach, input, send, keys, files, posts } = await setup(page);
  const submitted: string[] = [];
  await page.route("**/v1/sessions/*/runs", (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    submitted.push(req.headers()["idempotency-key"]);
    return submitted.length <= 2 ? route.abort("failed") : route.fallback();
  });
  await attach.click();
  await input.fill("保留版本");
  await send.click();
  await expect(page.getByText(/未收到提交确认/)).toBeVisible();
  await expect(input).toHaveValue("保留版本");
  await send.click();
  await expect(page.getByText("收到", { exact: true })).toBeVisible();
  expect(submitted).toEqual([keys[0], keys[0], keys[0]]);
  expect(posts).toEqual([
    { text: "保留版本", files: [], artifact: { fileId: files[0].id, baseId: files[1].id } },
  ]);
});
