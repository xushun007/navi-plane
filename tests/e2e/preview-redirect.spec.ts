import { once } from "node:events";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, test } from "@playwright/test";
import { previewGateway } from "../../apps/control-plane/src/http/preview-gateway.ts";

test.use({ channel: "chrome" });

test("keeps chained redirects in the authorized preview frame", async ({ page }) => {
  const paths: string[] = [];
  const app = createServer((req, res) => {
    paths.push(req.url ?? "");
    if (req.url === "/") return res.writeHead(302, { location: "/app/" }).end();
    if (req.url === "/app/") return res.writeHead(307, { location: "start" }).end();
    if (req.url === "/app/start")
      return res.writeHead(308, { location: "http://localhost:5173/done?q=1#ok" }).end();
    if (req.url === "/exit")
      return res.writeHead(301, { location: "https://example.invalid/" }).end();
    res.end("App ready");
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const { gateway, issue } = previewGateway();
  const parent = createServer();
  try {
    parent.listen(0, "127.0.0.1");
    await once(parent, "listening");
    await gateway.listen({ host: "127.0.0.1", port: 0 });
    const origin = `http://127.0.0.1:${(parent.address() as AddressInfo).port}`;
    const { url } = issue({
      origin,
      appPort: 5173,
      valid: async () => true,
      connect: () => connect((app.address() as AddressInfo).port, "127.0.0.1"),
    });
    parent.on("request", (_req, res) =>
      res
        .writeHead(200, { "content-type": "text/html" })
        .end(
          `<iframe sandbox="allow-scripts allow-same-origin allow-forms" src="${url}"></iframe>`,
        ),
    );
    await page.goto(origin);
    expect(paths).toEqual(["/", "/app/", "/app/start", "/done?q=1"]);
    await expect(page.frameLocator("iframe").getByText("App ready")).toBeVisible();
    expect(page.frames()[1].url()).toBe(`${url}done?q=1#ok`);
    const external: string[] = [];
    await page.route("https://example.invalid/**", (route) => {
      external.push(route.request().url());
      return route.abort();
    });
    const blocked = page.waitForResponse(`${url}exit`);
    await page
      .locator("iframe")
      .evaluate((frame, src) => frame.setAttribute("src", src), `${url}exit`);
    expect((await blocked).status()).toBe(502);
    await expect(
      page.frameLocator("iframe").getByText("预览已阻止无效或跨应用的跳转。"),
    ).toBeVisible();
    expect(external).toEqual([]);
  } finally {
    await gateway.close();
    app.closeAllConnections();
    app.close();
    parent.closeAllConnections();
    parent.close();
  }
});
