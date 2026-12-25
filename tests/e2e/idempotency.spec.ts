import { expect, test } from "@playwright/test";
import { offlineFixture } from "./offlineFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

test("reuses the key after lost first and follow-up responses, then rotates after confirmation", async ({
  page,
  request,
}) => {
  const attempts: { key: string; id: string; sessionId: string }[] = [];
  await page.route(/\/v1\/(sessions\/[^/]+\/)?runs$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    const { id, sessionId } = await response.json();
    attempts.push({ id, sessionId, key: route.request().headers()["idempotency-key"] });
    if ([1, 3, 4].includes(attempts.length)) return route.abort("failed");
    await route.fulfill({ response });
  });
  await offlineFixture(page);
  await page.goto("/");
  const input = page.getByRole("textbox");
  const send = page.getByRole("button", { name: "发送", exact: true });
  await input.fill("计算 24 × 7");
  await send.click();
  await expect(page.locator("small.SUCCEEDED")).toHaveCount(1);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  const sid = attempts[0].sessionId;
  await input.fill("你好");
  await send.click();
  await expect(page.getByText(/未收到提交确认/)).toBeVisible();
  await expect(input).toHaveValue("你好");
  await send.click();
  await expect(page.locator("small.SUCCEEDED")).toHaveCount(2);
  expect(attempts[2]).toEqual(attempts[3]);
  expect(attempts[2]).toEqual(attempts[4]);
  await input.fill("你好");
  await send.click();
  await expect(page.locator("small.SUCCEEDED")).toHaveCount(3);
  expect(attempts[5].key).not.toBe(attempts[4].key);
  expect(await (await request.get(`/v1/sessions/${sid}/runs`)).json()).toHaveLength(3);
});

test("recovers an acknowledged first submission after refresh without reuploading", async ({
  page,
}) => {
  const ids: string[] = [];
  await page.route("**/v1/runs", async (route) => {
    const response = await route.fetch();
    ids.push((await response.json()).sessionId);
    await route.abort("failed");
  });
  await offlineFixture(page);
  await page.goto("/");
  const pick = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await pick).setFiles({
    name: "report.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("file-content"),
  });
  await page.getByRole("textbox").fill("read-report");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByText(/未收到提交确认/)).toBeVisible();
  const saved = await page.evaluate(() => sessionStorage.getItem("navi.pending.new"));
  expect(saved).toBeTruthy();
  expect(saved).not.toMatch(/report|file-content/);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`${ids[0]}$`));
  await expect(page.locator("small.SUCCEEDED")).toHaveCount(1);
  expect(ids).toEqual([ids[0], ids[0]]);
  expect(await page.evaluate(() => sessionStorage.getItem("navi.pending.new"))).toBeNull();
});

test("binds first-message retries to the model and ordered attachment contents", async ({
  request,
}) => {
  const key = crypto.randomUUID();
  const headers = { "Idempotency-Key": key };
  const files = [
    { name: "one.txt", data: "YQ==" },
    { name: "two.txt", data: "Yg==" },
  ];
  const data = { text: "compare", files };
  expect(await (await request.get("/v1/submission", { headers })).json()).toBeNull();
  const original = await (await request.post("/v1/runs", { headers, data })).json();
  expect(await (await request.get("/v1/submission", { headers })).json()).toEqual({
    id: original.id,
    sessionId: original.sessionId,
  });
  for (const change of [
    { text: "changed" },
    { ref: "a".repeat(64) },
    { files: files.toReversed() },
    { files: [{ ...files[0], name: "other.txt" }, files[1]] },
    { files: [{ ...files[0], data: "Yw==" }, files[1]] },
  ]) {
    const conflict = await request.post("/v1/runs", { headers, data: { ...data, ...change } });
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toEqual({ code: "KEY_CONFLICT" });
  }
  const replay = await (await request.post("/v1/runs", { headers, data })).json();
  expect(replay.id).toBe(original.id);
  expect(replay.files.filter((file: { kind: string }) => file.kind === "input")).toHaveLength(2);
});
