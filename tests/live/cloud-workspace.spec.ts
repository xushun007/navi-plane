import { expect, test } from "@playwright/test";
import { run, sandboxResource, session, workList } from "../../packages/protocol/src/public.ts";

test.describe.configure({ retries: 0 });
test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });
test("Codex reuses the cloud guest and workspace across a reload", async ({ page }) => {
  test.skip(
    process.env.NAVI_LIVE_CLOUD_WORKSPACE !== "1",
    "Requires paid model and cloud resources",
  );
  test.setTimeout(240000);
  await page.goto("/");
  await page.getByRole("combobox", { name: "选择 Agent" }).selectOption("runtime-workspace");
  await page.getByRole("button", { name: "高级设置" }).click();
  await page.getByRole("combobox", { name: "Harness" }).selectOption("Codex App Server");
  await page.getByRole("combobox", { name: "沙箱" }).selectOption("云端 Linux");
  await page.getByRole("button", { name: "应用", exact: true }).click();
  const marker = crypto.randomUUID();
  async function send(command: string) {
    await page
      .getByRole("textbox", { name: "输入消息" })
      .fill(`请仅调用一次 bash 执行以下命令，不调用其他工具，仅回复实际输出或成功。\n${command}`);
    await page.getByRole("button", { name: "发送", exact: true }).click();
  }
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/v1/runs" &&
      !!r.request().postData()?.includes(marker),
    { timeout: 30000 },
  );
  await send(`echo ${marker} > /work/probe.txt`);
  const submission = run.parse(await (await created).json());
  expect(submission.text).toContain(marker);
  const fresh = session
    .array()
    .parse(await (await page.request.get("/v1/sessions")).json())
    .find((s) => s.id === submission.sessionId);
  if (!fresh) throw new Error("New session not found");
  const root = `/v1/sessions/${fresh.id}`;
  console.log("Cloud test session", fresh.id);
  const resource = async () =>
    sandboxResource.parse(await (await page.request.get(`${root}/sandbox`)).json());
  async function completed(turn: number) {
    await expect(
      page.locator("small.SUCCEEDED,small.FAILED,small.INTERRUPTED,small.CANCELLED"),
    ).toHaveCount(turn, { timeout: 90000 });
    const runs = run.array().parse(await (await page.request.get(`${root}/runs`)).json());
    expect(runs).toHaveLength(turn);
    const latest = runs[turn - 1];
    expect(latest.status).toBe("SUCCEEDED");
    expect(latest.steps).toMatchObject([{ tool: "bash", status: "success", exitCode: 0 }]);
    return latest;
  }
  try {
    expect(fresh.target?.harness).toBe("Codex App Server");
    expect(fresh.target?.cloud).toBeDefined();
    await completed(1);
    const guest = await resource();
    expect(guest.state).toBe("running");
    expect(guest.id).toBeTruthy();
    const tree = workList.parse(await (await page.request.get(`${root}/workspace`)).json());
    expect(tree.entries).toContainEqual(
      expect.objectContaining({ path: "probe.txt", kind: "file" }),
    );
    const saved = await page.request.get(`${root}/workspace/file`, {
      params: { version: tree.version, path: "probe.txt" },
    });
    expect((await saved.text()).trim()).toBe(marker);
    await page.reload();
    await expect(page.locator("small.SUCCEEDED")).toHaveCount(1);
    await send("cat /work/probe.txt");
    const second = await completed(2);
    expect(second.steps[0].stdout?.trim()).toBe(marker);
    expect(await resource()).toMatchObject({ state: "running", id: guest.id });
    await expect(page.locator(".assistant").last()).toContainText("cat /work/probe.txt");
  } finally {
    const current = await resource();
    if (current.busy) console.warn("Busy test session, verify sandbox cleanup", fresh.id);
    if (!current.busy && current.id && current.state !== "released") {
      const released = await page.request.post(`${root}/sandbox`, {
        data: { action: "destroy", id: current.id },
      });
      expect(released.ok()).toBe(true);
      expect(sandboxResource.parse(await released.json()).state).toBe("released");
    }
  }
});
