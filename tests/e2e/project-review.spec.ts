import { createHash, randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
async function proposal(page: Page, stale = false) {
  const sessionId = randomUUID(),
    id = randomUUID();
  const contents = new Map<string, string>();
  function file(name: string, content: string) {
    const key = randomUUID();
    contents.set(key, content);
    return {
      id: key,
      name,
      kind: "output",
      bytes: Buffer.byteLength(content),
      sha256: createHash("sha256").update(content).digest("hex"),
    };
  }
  const source = [
    "<!doctype html>",
    "<h1>Manual</h1>",
    "<div>1</div>",
    "<div>2</div>",
    "<div>3</div>",
    "<div>4</div>",
    "<div>5</div>",
    "<footer>keep</footer>",
  ].join("\n");
  const entry = file("index.html", source);
  const css = file("style.css", "h1{color:red}");
  const edited = file(entry.name, source.replace("Manual", "Manual edit").replace("keep", "drop"));
  const changed = file(css.name, "h1{color:green}");
  const turns = [
    {
      id,
      sessionId,
      text: "change theme",
      answer: "ready",
      started: 1,
      finished: 2,
      status: "SUCCEEDED",
      sequence: 2,
      artifact: { fileId: entry.id, baseId: entry.id, projectVersion: 1 },
      files: [edited, changed],
    },
  ];
  const posts: unknown[] = [];
  let state: object = { status: "pending" };
  await page.route("**/v1/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === "/v1/me") return route.fulfill({ json: { tenantId: "local", ownerId: "local" } });
    if (path === "/v1/capabilities") return route.fulfill({ json: { target: null } });
    if (path === "/v1/sessions")
      return route.fulfill({ json: [{ id: sessionId, title: "Review", target: null }] });
    if (path.endsWith("/runs")) return route.fulfill({ json: turns });
    if (path.endsWith("/project-versions")) return route.fulfill({ json: [[entry, css]] });
    if (path.endsWith("/project-review")) {
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        posts.push(body);
        if (stale && body.action === "apply")
          return route.fulfill({ status: 409, json: { code: "STALE_VERSION" } });
        state =
          body.action === "apply" ? { status: "applied", version: 2 } : { status: "rejected" };
      }
      return route.fulfill({ json: state });
    }
    const body = contents.get(path.split("/").at(-1) ?? "");
    return body ? route.fulfill({ body }) : route.fulfill({ status: 404 });
  });
  await page.goto(`/c/${sessionId}`);
  await page.getByRole("button", { name: /审阅修改/ }).click();
  const modal = page.getByRole("dialog", { name: "审阅项目修改" });
  return { modal, posts, source };
}

test("accepts only complete agent files, and previews exactly what gets committed", async ({
  page,
}) => {
  const { modal, posts, source } = await proposal(page);
  expect(await modal.evaluate((el) => el.clientWidth / innerWidth)).toBeGreaterThan(0.9);
  const apply = modal.getByRole("button", { name: "应用为新版本" });
  await expect(apply).toBeDisabled();
  await expect(modal.locator(".cm-content").first()).toHaveAttribute("contenteditable", "false");
  await modal.getByRole("button", { name: "接受此文件" }).click();
  await expect(apply).toBeDisabled();
  await modal.getByRole("button", { name: "style.css" }).click();
  await modal.getByRole("button", { name: "保留原文件" }).click();
  await modal.getByRole("button", { name: "预览结果" }).click();
  await expect(modal.frameLocator("iframe").getByRole("heading")).toHaveText("Manual edit");
  expect(posts).toEqual([]);
  await apply.click();
  await expect(page.getByText("已应用到 v2", { exact: false }).first()).toBeVisible();
  expect(posts).toEqual([
    {
      action: "apply",
      files: [
        {
          name: "index.html",
          content: source.replace("Manual", "Manual edit").replace("keep", "drop"),
        },
      ],
    },
  ]);
  await page.reload();
  await expect(page.getByRole("button", { name: /已应用到 v2/ })).toBeVisible();
});
test("blocks stale proposals and preserves the option to reject", async ({ page }) => {
  const { modal, posts } = await proposal(page, true);
  await modal.getByRole("button", { name: "接受此文件" }).click();
  await modal.getByRole("button", { name: "style.css" }).click();
  await modal.getByRole("button", { name: "接受此文件" }).click();
  await modal.getByRole("button", { name: "应用为新版本" }).click();
  await expect(modal.getByRole("alert")).toContainText("已有新版本");
  await expect(modal.getByRole("button", { name: "应用为新版本" })).toBeDisabled();
  page.once("dialog", (d) => d.accept());
  await modal.getByRole("button", { name: "拒绝提案" }).click();
  await expect(page.getByRole("button", { name: /已拒绝/ })).toBeVisible();
  expect(posts.at(-1)).toEqual({ action: "reject" });
});
