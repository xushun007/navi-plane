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
  await page.locator(".steps summary").click();
  await expect(page.getByText("解析附件 样例.txt")).toBeVisible();
  const original = await page.locator(".user a.file").getAttribute("href");
  const result = await page.locator(".assistant a.file").getAttribute("href");
  if (!original || !result) throw Error("Missing links");
  expect(await (await request.get(original)).body()).toEqual(file.buffer);
  expect(await (await request.get(result)).text()).toContain("Number 42\n第二行");
  const other = await (await request.post("/v1/sessions")).json();
  expect((await request.get(result.replace(page.url().split("#")[1], other.id))).status()).toBe(
    404,
  );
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
