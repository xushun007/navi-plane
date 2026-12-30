import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({
  channel: "chrome",
  baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173",
  permissions: ["clipboard-read", "clipboard-write"],
});

test("waits for completion, renders inert Mermaid images and preserves source on error", async ({
  page,
}) => {
  const sessionId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const graph = 'flowchart LR\n A[开始] --> B[完成]\n click A "https://example.org/secret"';
  const answer = [graph, "sequenceDiagram\n A->>B: Hello", "invalid diagram"]
    .map((text) => ["```mermaid", text, "```"].join("\n"))
    .join("\n\n");
  const run = {
    id,
    sessionId,
    started: Date.now(),
    finished: null,
    text: "展示流程",
    status: "RUNNING",
    sequence: 1,
    answer,
  };
  const file = {
    id: crypto.randomUUID(),
    name: "流程.md",
    kind: "output",
    bytes: Buffer.byteLength(answer),
    sha256: createHash("sha256").update(answer).digest("hex"),
  };
  const end = { ...run, files: [file], status: "SUCCEEDED", sequence: 2, finished: Date.now() };
  const external: string[] = [];
  await page.route("https://example.org/**", (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(`/files/${file.id}`)) return route.fulfill({ body: answer });
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/v1/me") return send({ tenantId: "local", ownerId: "local" });
    if (path === "/v1/capabilities") return send({ target: null });
    if (path === "/v1/sessions") return send([{ id: sessionId, target: null, title: run.text }]);
    if (path.endsWith("/runs")) return send([run]);
    if (path.endsWith("/events")) {
      await promise;
      return route.fulfill({
        contentType: "text/event-stream",
        body: `id: 2\ndata: ${JSON.stringify({ type: "run.finished", runId: id, sequence: 2, run: end })}\n\n`,
      });
    }
    return send([]);
  });
  await page.goto(`/c/${sessionId}`);
  const blocks = page.locator(".mermaid-block");
  await expect(blocks).toHaveCount(3);
  await expect(blocks.first().locator("pre")).toContainText(graph);
  await expect(blocks.locator("img")).toHaveCount(0);
  resolve();
  const first = blocks.first();
  const image = first.getByRole("img");
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty("complete", true);
  expect(
    await image.evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth > 0),
  ).toBe(true);
  await expect(blocks.nth(1).getByRole("img")).toBeVisible();
  await expect(blocks.last().getByRole("status")).toContainText("已显示源码");
  await expect(blocks.last().locator("pre")).toContainText("invalid diagram");
  await first.getByText("源码", { exact: true }).click();
  await expect(first.locator("pre")).toContainText(graph);
  await first.getByText("复制代码").click();
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trim()))
    .toBe(graph);
  await first.getByText("图表", { exact: true }).click();
  await page.setViewportSize({ width: 390, height: 790 });
  await first.getByLabel("放大图表").first().click();
  await expect(page.getByRole("dialog", { name: "放大图表" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "放大图表" })).toHaveCount(0);
  await expect(blocks.locator("a,script,foreignObject")).toHaveCount(0);
  await page.getByText(file.name, { exact: true }).click();
  const preview = page.getByLabel("Markdown 预览");
  await expect(preview.getByRole("img")).toHaveCount(2);
  await expect(preview.locator("pre")).toContainText("invalid diagram");
  expect(external).toEqual([]);
});
