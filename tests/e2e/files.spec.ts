import { expect, test } from "@playwright/test";
import { offlineFixture } from "./offlineFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("attach, extract, download and rate a reply", async ({ page, request }) => {
  await offlineFixture(page);
  await page.goto("/");
  const pick = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click({ timeout: 4000 });
  const file = {
    name: "样例.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Number 42\n第二行"),
  };
  await (await pick).setFiles([file, { ...file, name: "extra.md" }]);
  await page.getByRole("button", { name: "移除 extra.md" }).click({ timeout: 3500 });
  await page.getByRole("textbox", { name: "输入消息" }).fill("提取文件");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator("small.SUCCEEDED")).toBeVisible();
  await page.locator(".steps > summary").click();
  await expect(page.getByText("解析附件 样例.txt")).toBeVisible();
  const original = await page.locator(".user a.file").getAttribute("href");
  const result = await page.locator(".assistant a.file").getAttribute("href");
  if (!original || !result) throw Error("Missing links");
  expect(await (await request.get(original)).body()).toEqual(file.buffer);
  expect(await (await request.get(result)).text()).toContain("Number 42\n第二行");
  const other = await (await request.post("/v1/sessions")).json();
  expect(
    (
      await request.get(result.replace(new URL(page.url()).pathname.slice("/c/".length), other.id))
    ).status(),
  ).toBe(404);
  const up = page.getByRole("button", { name: "有帮助", exact: true });
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".assistant a.file")).toHaveAttribute("href", result);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 Markdown" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
});

test("explicitly reuse an input after refresh without uploading it again", async ({
  page,
  request,
}) => {
  await offlineFixture(page);
  await page.goto("/");
  const pick = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await pick).setFiles({
    name: "sales.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("amount\n234"),
  });
  await page.getByRole("textbox", { name: "输入消息" }).fill("提取");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator("small.SUCCEEDED")).toBeVisible();
  await page.reload();
  const original = await page.locator(".user a.file").getAttribute("href");
  const output = await page.locator(".assistant a.file").getAttribute("href");
  if (!original || !output) throw Error("missing file");
  const fileId = original.split("/").pop();
  const session = original.split("/")[3];
  const other = await (await request.post("/v1/sessions")).json();
  for (const [sid, id] of [
    [other.id, fileId],
    [session, output.split("/").pop()],
  ]) {
    const res = await request.post(`/v1/sessions/${sid}/runs`, {
      headers: { "Idempotency-Key": crypto.randomUUID() },
      data: { text: "extract", files: [{ fileId: id }] },
    });
    expect(res.status()).toBe(404);
  }
  const reuse = page.getByRole("button", { name: "再次引用 sales.csv" });
  await reuse.click();
  await expect(page.getByText("历史附件")).toBeVisible();
  await page.getByRole("button", { name: "移除 sales.csv" }).click();
  await reuse.click();
  await page.getByRole("textbox", { name: "输入消息" }).fill("再提取");
  const sent = page.waitForRequest(
    (req) => req.url().endsWith(`/sessions/${session}/runs`) && req.method() === "POST",
  );
  await page.getByRole("button", { name: "发送" }).click();
  expect((await sent).postDataJSON().files).toEqual([{ fileId }]);
  await expect(page.locator("small.SUCCEEDED")).toHaveCount(2);
  await page.reload();
  await expect(page.locator(".user a.file").last()).toHaveAttribute("href", original);
  const result = await page.locator(".assistant a.file").last().getAttribute("href");
  if (!result) throw Error("missing output");
  expect(result).not.toEqual(output);
  expect(await (await request.get(result)).text()).toContain("234");
});
