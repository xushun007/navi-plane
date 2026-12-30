import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { expect, type Page, test } from "@playwright/test";

const web = process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173";
test.use({ channel: "chrome", baseURL: web });

async function openSession(page: Page, source: string, failFirst = false) {
  const sessionId = crypto.randomUUID();
  const file = {
    id: crypto.randomUUID(),
    name: "月报.html",
    kind: "output",
    bytes: Buffer.byteLength(source),
    sha256: createHash("sha256").update(source).digest("hex"),
  };
  await page.route("**/v1/me", (route) =>
    route.fulfill({ json: { tenantId: "local", ownerId: "local" } }),
  );
  await page.route("**/v1/capabilities", (route) => route.fulfill({ json: { target: null } }));
  await page.route("**/v1/sessions", (route) =>
    route.fulfill({ json: [{ id: sessionId, title: "报告", target: null }] }),
  );
  await page.route(`**/v1/sessions/${sessionId}/runs`, (route) =>
    route.fulfill({
      json: [
        {
          id: crypto.randomUUID(),
          sessionId,
          started: 1000,
          finished: 2000,
          sequence: 2,
          status: "SUCCEEDED",
          text: "生成 HTML 报告",
          answer: "报告已生成",
          files: [file],
        },
      ],
    }),
  );
  // Chrome downloads bypass Playwright's fetch interception. Serve the attachment over HTTP.
  const server = createServer((req, res) => {
    if (req.url === `/v1/sessions/${sessionId}/files/${file.id}`) {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      });
      res.end(failFirst ? "corrupted" : source);
      failFirst = false;
      return;
    }
    const upstream = request(new URL(req.url ?? "/", web), (reply) => {
      res.writeHead(reply.statusCode ?? 500, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    upstream.end();
  });
  page.on("close", () => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  await page.goto(`http://127.0.0.1:${address.port}/c/${sessionId}`);
  const preview = page.getByRole("button", { name: /月报.html.*预览/ });
  await preview.click();
  return preview;
}

test("isolates static HTML, displays literal source and downloads original bytes after reload", async ({
  page,
  context,
}) => {
  const source = `<!doctype html>
  <meta http-equiv="refresh" content="0;url=https://blocked.test/nav">
  <style>@import "https://blocked.test/style";h1{color:rgb(12, 34, 56);background-image:url(https://blocked.test/css)}</style>
  <h1>安全预览</h1><img src="https://blocked.test/image">
  <iframe src="https://blocked.test/frame"></iframe>
  <script>parent.document.body.innerHTML='broken';window.open('https://blocked.test/')</script>
  <a href="https://blocked.test/link" target="_blank">查看详情</a>`;
  const external: string[] = [];
  await context.route("https://blocked.test/**", (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  const preview = await openSession(page, source);
  const dialog = page.getByRole("dialog");
  const frame = dialog.frameLocator("iframe");
  await expect(frame.getByRole("heading")).toHaveCSS("color", "rgb(12, 34, 56)");
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  expect(
    await dialog
      .locator("iframe")
      .evaluate((frame) => frame instanceof HTMLIFrameElement && frame.contentDocument === null),
  ).toBe(true);
  await frame.getByText("查看详情").click();
  await expect(dialog).toContainText("动态内容无法预览");
  await dialog.getByRole("button", { name: "源码" }).click();
  await expect(dialog.locator("code .tok-tag").first()).toBeVisible();
  expect(await dialog.locator("code").textContent()).toBe(source);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await preview.click();
  await expect(frame.getByRole("heading")).toHaveText("安全预览");
  const pending = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载原文件" }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("月报.html");
  expect(await readFile(await download.path(), "utf8")).toBe(source);
  expect(external).toEqual([]);
  expect(context.pages()).toHaveLength(1);
});

test("recovers from invalid bytes and explains an empty canvas on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const source = "<canvas></canvas><script>draw()</script>";
  await openSession(page, source, true);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("无法读取或验证文件");
  await dialog.getByRole("button", { name: "重试" }).click();
  await expect(dialog).toContainText("预览可能为空");
  await expect(dialog).toContainText("Canvas");
  await dialog.getByRole("button", { name: "源码" }).click();
  await expect(dialog.locator("code")).toHaveText(source);
  await expect(dialog.getByRole("link")).toBeInViewport();
  await dialog.getByRole("button", { name: "关闭预览" }).click();
  await expect(dialog).not.toBeVisible();
});

test("runs inline Canvas code only after consent and discards state on reset, stop and close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const source = `<canvas width="100" height="80"></canvas><button>绘制</button><output>0</output>
    <script>
      const ctx=document.querySelector("canvas").getContext("2d");
      const output=document.querySelector("output");
      document.querySelector("button").onclick=()=>{
        ctx.fillStyle="red";
        ctx.fillRect(0,0,10,10);
        output.value=String(ctx.getImageData(1,1,1,1).data[0]);
      };
    </script>`;
  const open = await openSession(page, source);
  const dialog = page.getByRole("dialog");
  const click = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const interactive = dialog.locator('iframe[title="HTML 交互预览"]');
  const frame = interactive.contentFrame().frameLocator("iframe");
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await click("运行交互预览");
  await expect(dialog).toContainText("不能保证完全离线");
  await expect(interactive).toHaveCount(0);
  await click("取消");
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await click("运行交互预览");
  await click("确认运行");
  await expect(interactive).toHaveAttribute("sandbox", "allow-scripts");
  await expect(interactive).toHaveAttribute("credentialless", "");
  await frame.getByRole("button").click();
  await expect(frame.locator("output")).toHaveText("255");
  await click("重置");
  await expect(frame.locator("output")).toHaveText("0");
  await click("停止运行");
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
  await click("运行交互预览");
  await click("确认运行");
  await expect(frame.locator("canvas")).toBeVisible();
  await click("源码");
  await expect(interactive).toHaveCount(0);
  expect(await dialog.locator("code").textContent()).toBe(source);
  await click("运行交互预览");
  await click("确认运行");
  await expect(frame.locator("canvas")).toBeVisible();
  await click("关闭预览");
  await open.click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
});

test("denies host access, storage, subrequests, popups and self-navigation", async ({
  page,
  context,
}) => {
  const blocked: string[] = [];
  await context.route("https://blocked.test/**", (route) => {
    blocked.push(route.request().url());
    return route.abort();
  });
  await openSession(
    page,
    `<output></output><button>跳转</button>
    <script src="https://blocked.test/script"></script>
    <img src="https://blocked.test/image">
    <script>
      const denied=(cb)=>{try{cb();return false}catch{return true}};
      const checks=[
        origin==="null",document.baseURI==="about:blank",!document.referrer,
        denied(()=>top.document),denied(()=>parent.document),denied(()=>document.cookie),
        denied(()=>localStorage.length),denied(()=>sessionStorage.length),
        window.open("https://blocked.test/window")===null,
        denied(()=>{top.location="https://blocked.test/top"})
      ];
      document.querySelector("button").onclick=()=>location.href="https://blocked.test/self";
      fetch("https://blocked.test/fetch").catch(()=>{
        document.querySelector("output").textContent=JSON.stringify(checks);
      });
    </script>`,
  );
  const initial = page.url();
  const dialog = page.getByRole("dialog");
  const violation = page.waitForEvent("console", (msg) => msg.text().includes("frame-src"));
  await dialog.getByRole("button", { name: "运行交互预览" }).click();
  await dialog.getByRole("button", { name: "确认运行" }).click();
  const frame = dialog.frameLocator("iframe").frameLocator("iframe");
  await expect(frame.locator("output")).toHaveText(JSON.stringify(Array(10).fill(true)));
  await frame.getByRole("button").click();
  await violation;
  expect(blocked).toEqual([]);
  expect(context.pages()).toHaveLength(1);
  expect(page.url()).toBe(initial);
  await dialog.getByRole("button", { name: "停止运行" }).click();
  await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
});

test("browses HTML versions without edit, save or restore actions", async ({ page }) => {
  const original = "<h1>原文</h1>";
  const newer = "<h1>新版本</h1>";
  const files = [original, newer].map((text) => ({
    id: String(crypto.randomUUID()),
    name: "月报.html",
    kind: "output",
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
  }));
  const methods: string[] = [];
  await page.route("**/files/*/versions", async (route) => {
    const req = route.request();
    methods.push(req.method());
    files[0].id = req.url().split("/").at(-2) ?? "";
    return route.fulfill({ json: files });
  });
  await page.route(`**/files/${files[1].id}`, (route) => route.fulfill({ body: newer }));
  await openSession(page, original);
  const dialog = page.getByRole("dialog");
  const versions = dialog.getByLabel("文件版本");
  const writes = dialog.getByRole("button", { name: /编辑|保存|恢复|草稿/ });
  const heading = dialog.frameLocator("iframe").getByRole("heading");
  await expect(versions).toHaveValue("1");
  await expect(heading).toHaveText("新版本");
  await expect(writes).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "下载此版本" })).toHaveAttribute(
    "href",
    new RegExp(`${files[1].id}$`),
  );
  await versions.selectOption("0");
  await expect(heading).toHaveText("原文");
  await expect(writes).toHaveCount(0);
  await dialog.getByRole("button", { name: "源码" }).click();
  await expect(dialog.locator("code")).toHaveText(original);
  await expect(dialog.locator("textarea,[contenteditable=true]")).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "下载原文件" })).toHaveAttribute(
    "href",
    new RegExp(`${files[0].id}$`),
  );
  await versions.selectOption("1");
  await expect(heading).toHaveText("新版本");
  expect(methods).toEqual(["GET"]);
});

test("resizes beside chat and keeps HTML read-only across full-screen and compact layouts", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const original = "<h1>原版</h1>";
  const external: string[] = [];
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.route("**/files/*/versions", (route) =>
    route.fulfill({
      json: [
        {
          id: route.request().url().split("/").at(-2),
          name: "月报.html",
          kind: "output",
          bytes: Buffer.byteLength(original),
          sha256: createHash("sha256").update(original).digest("hex"),
        },
      ],
    }),
  );
  await openSession(page, original);
  const dialog = page.getByRole("dialog");
  const width = () => dialog.evaluate((element) => element.getBoundingClientRect().width);
  const initial = await width();
  expect(initial).toBeLessThan(800);
  const chat = page.getByRole("textbox", { name: "输入消息" });
  const columnWidth = () => page.locator(".dock").evaluate((el) => el.clientWidth);
  const beforeDrag = await columnWidth();
  await chat.fill("继续对话");
  const divider = dialog.getByRole("button", { name: "调整文件面板宽度" });
  const box = await divider.boundingBox();
  if (!box) throw new Error("Missing resize handle");
  await page.mouse.move(box.x + 3, box.y + 90);
  await page.mouse.down();
  await page.mouse.move(box.x - 125, box.y + 90, { steps: 5 });
  await page.mouse.up();
  expect(await width()).toBeGreaterThan(initial + 100);
  expect(await columnWidth()).toBeLessThan(beforeDrag - 100);
  await divider.press("ArrowRight");
  expect(await width()).toBeLessThan(initial + 110);
  await dialog.getByRole("button", { name: "源码" }).click();
  await expect(dialog.locator("code")).toHaveText(original);
  await expect(dialog.locator("[contenteditable=true]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "全屏" }).click();
  expect(await width()).toBe(1280);
  await dialog.getByRole("button", { name: "退出全屏" }).click();
  await expect(chat).toHaveValue("继续对话");
  await expect(dialog.locator("code")).toHaveText(original);
  await page.setViewportSize({ width: 390, height: 760 });
  await expect.poll(width).toBe(390);
  await dialog.getByRole("button", { name: "收起文件" }).click();
  await expect(dialog).toBeHidden();
  await expect(chat).toHaveValue("继续对话");
  await page.getByRole("button", { name: "返回文件" }).click();
  await expect(dialog.frameLocator("iframe").getByRole("heading")).toHaveText("原版");
  await expect(dialog.getByRole("button", { name: /编辑|保存|恢复/ })).toHaveCount(0);
  expect(external).toEqual([]);
});

test("keeps messages and the composer aligned after closing the file panel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await openSession(page, "<h1>报告</h1>");
  await page.getByRole("button", { name: "收起文件" }).click();
  await expect(page.getByRole("complementary")).toBeVisible();
  expect(await page.locator(".dock").evaluate((el) => el.clientWidth)).toBe(880);
  await page.getByRole("button", { name: "切换侧栏" }).click();
  for (const [width, expected] of [
    [1280, 1109],
    [1440, 1120],
    [1920, 1120],
    [390, 360],
  ]) {
    await page.setViewportSize({ width, height: 850 });
    const columns = await page
      .locator(".thread .column")
      .evaluateAll((elements) =>
        elements.map((el) => [Math.round(el.getBoundingClientRect().x), el.clientWidth]),
      );
    expect(columns).toHaveLength(2);
    expect(columns[0]).toEqual(columns[1]);
    expect(columns[0]?.[1]).toBe(expected);
    expect(await page.locator(".thread").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
});
