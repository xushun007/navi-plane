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
  await page.goto(`http://127.0.0.1:${address.port}/#${sessionId}`);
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
