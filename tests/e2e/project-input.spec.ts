import { createHash, randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function fixture(page: Page, corrupt = false) {
  const sessionId = randomUUID();
  const target = { model: "fixture", ref: "d".repeat(64) };
  const content = new Map<string, string>();
  function file(name: string, source: string) {
    const id = randomUUID();
    content.set(id, source);
    return {
      id,
      name,
      kind: "output",
      bytes: Buffer.byteLength(source),
      sha256: createHash("sha256").update(source).digest("hex"),
    };
  }
  const entry = file("App.tsx", "export default () => <h1>Title</h1>");
  const next = file("App.tsx", "export default () => <h1>New</h1>");
  const css = file("main.css", "h1{color:red}");
  const second = file("main.css", "h1{color:blue}");
  const versions = [
    [entry, css],
    [entry, second],
    [next, second],
  ];
  let count = 2;
  const first = {
    id: randomUUID(),
    sessionId,
    text: "项目",
    answer: "已保存",
    started: 1,
    finished: 2,
    sequence: 2,
    status: "SUCCEEDED",
    files: versions[0],
  };
  const history: unknown[] = [first];
  const posts: unknown[] = [];
  const path = `/v1/sessions/${sessionId}`;
  await page.route("**/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url()).pathname;
    if (url === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (url === "/v1/capabilities") return route.fulfill({ json: { target } });
    if (url === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: "示例", target }] });
    if (url === `${path}/runs`) {
      if (req.method() === "GET") return route.fulfill({ json: history });
      const data = req.postDataJSON();
      posts.push(data);
      if (data.artifact && data.artifact.projectVersion !== count)
        return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
      const item = {
        ...first,
        id: randomUUID(),
        text: data.text,
        artifact: data.artifact,
        answer: "收到",
        files: [],
      };
      history.push(item);
      return route.fulfill({ json: item });
    }
    if (url === `${path}/files/${entry.id}/project-versions`)
      return route.fulfill({ json: versions.slice(0, count) });
    const id = url.split("/").at(-1);
    if (id && content.has(id)) return route.fulfill({ body: corrupt ? "bad" : content.get(id) });
    return route.abort();
  });
  await page.goto(`/#${sessionId}`);
  const open = page.getByRole("button", { name: /预览项目/ });
  await open.click();
  return {
    entry,
    next,
    posts,
    open,
    attach: page.getByRole("button", { name: "引用此版本" }),
    input: page.getByRole("textbox", { name: "输入消息" }),
    send: page.getByRole("button", { name: "发送", exact: true }),
    select: page.getByRole("combobox", { name: "项目版本" }),
    advance: () => {
      count = 3;
    },
    notify: () =>
      page.evaluate((fileId) => {
        window.dispatchEvent(new CustomEvent("navi:project-saved", { detail: { fileId } }));
      }, entry.id),
  };
}

test("references a verified project version explicitly and preserves the receipt on reload", async ({
  page,
}) => {
  const { entry, attach, posts, input, send, select } = await fixture(page);
  await expect(attach).toBeEnabled();
  await select.selectOption("0");
  await expect(attach).toBeDisabled();
  await select.selectOption("1");
  await attach.click();
  await expect(page.locator(".artifact-input")).toContainText("本轮引用项目 · App.tsx · v2");
  await input.fill("只改颜色");
  await send.click();
  const receipt = page.getByText("本轮引用项目 · v2", { exact: true });
  await expect(receipt).toBeVisible();
  await expect(attach).toBeEnabled();
  expect(posts).toEqual([
    {
      text: "只改颜色",
      files: [],
      artifact: { fileId: entry.id, baseId: entry.id, projectVersion: 2 },
    },
  ]);
  await page.reload();
  await expect(receipt).toBeVisible();
});

test("refreshes reviewed projects and requires reattaching after a stale version rejection", async ({
  page,
}) => {
  const { entry, next, attach, input, send, posts, select, advance, notify } = await fixture(page);
  await attach.click();
  await input.fill("改标题");
  advance();
  await send.click();
  await expect(page.getByText(/引用的版本已过期/)).toBeVisible();
  await expect(input).toHaveValue("改标题");
  await expect(send).toBeDisabled();
  await notify();
  await expect(select).toHaveValue("2");
  await page.getByRole("button", { name: "更换引用" }).click();
  await send.click();
  await expect(page.getByText("本轮引用项目 · v3", { exact: true })).toBeVisible();
  expect(posts[1]).toEqual({
    text: "改标题",
    files: [],
    artifact: { fileId: entry.id, baseId: next.id, projectVersion: 3 },
  });
});

test("never overwrites a dirty draft on review and only reloads after explicit discard", async ({
  page,
}) => {
  const { attach, input, send, select, advance, notify } = await fixture(page);
  await attach.click();
  await input.fill("改标题");
  await page.getByRole("button", { name: "编辑项目" }).click();
  const editor = page.locator(".cm-content[contenteditable=true]");
  await editor.focus();
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText("localDraft");
  await expect(send).toBeDisabled();
  await expect(page.locator(".artifact-input")).toContainText("草稿尚未保存");
  advance();
  await notify();
  await expect(page.getByText(/当前草稿仍保留/)).toBeVisible();
  await expect(editor).toHaveText("localDraft");
  await expect(select).toHaveValue("1");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "放弃修改" }).click();
  await expect(select).toHaveValue("2");
  await expect(send).toBeDisabled();
  await expect(page.getByRole("button", { name: "更换引用" })).toBeEnabled();
});

test("never offers to attach a corrupt project", async ({ page }) => {
  const { attach } = await fixture(page, true);
  await expect(page.getByRole("alert")).toContainText("校验失败");
  await expect(attach).toHaveCount(0);
});
