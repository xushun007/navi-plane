import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
  type TerminalClient,
  type TerminalServer,
  terminalClient,
} from "../../packages/protocol/src/public.ts";
import { guest, visit } from "./sandboxFixture";

test.use({ channel: "chrome", baseURL: process.env.NAVI_E2E_URL ?? "http://127.0.0.1:4173" });

async function openTerminal(page: Page, direct = false) {
  const { panel, sessionId, reads } = await visit(page);
  const frames: TerminalClient[] = [];
  const connections: WebSocketRoute[] = [];
  function send(event: TerminalServer) {
    connections[connections.length - 1].send(JSON.stringify(event));
  }
  await page.routeWebSocket(
    `**/v1/sessions/${sessionId}/terminal?expected=${guest.id}`,
    (socket) => {
      connections.push(socket);
      socket.onMessage((data) => frames.push(terminalClient.parse(JSON.parse(String(data)))));
      send({ type: "ready", ...(direct && { direct: true }) });
    },
  );
  await panel.getByRole("button", { name: "打开终端" }).click();
  const terminal = page.getByRole("dialog", { name: "沙箱终端" });
  await expect(terminal.getByRole("status")).toHaveText("已连接");
  await expect.poll(() => frames[0]?.type).toBe("resize");
  return { panel, terminal, reads, frames, connections, send };
}

test("terminal renders split UTF-8, sends keystrokes, resizes, and waits for save and close", async ({
  page,
}) => {
  const { panel, terminal, reads, frames, send, connections } = await openTerminal(page);
  expect(await terminal.evaluate((el) => el.clientWidth / innerWidth)).toBeGreaterThan(0.9);
  await expect(terminal.getByText(guest.id)).toBeVisible();
  await expect(terminal).toContainText("/work 最多 100000 项、500 MiB，单文件最多 2 MiB");
  const output = Buffer.from("测试 /work");
  for (const bytes of [output.subarray(0, 1), output.subarray(1)])
    send({ type: "output", data: bytes.toString("base64") });
  await expect(terminal.locator(".xterm-rows")).toContainText("测试 /work");
  await page.keyboard.type("pwd");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+c");
  await expect
    .poll(() =>
      frames
        .filter((f) => f.type === "input")
        .map((f) => f.data)
        .join(""),
    )
    .toBe("pwd\r\x03");
  await page.setViewportSize({ width: 375, height: 740 });
  await expect.poll(() => frames.filter((f) => f.type === "resize").length).toBeGreaterThan(1);
  expect(await terminal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await terminal.getByRole("button", { name: "保存工作区" }).click();
  await expect.poll(() => frames.at(-1)?.type).toBe("save");
  send({ type: "error", code: "CHECKPOINT_FAILED" });
  await expect(terminal.getByRole("alert")).toContainText("工作区保存失败");
  await terminal.getByRole("button", { name: "保存工作区" }).click();
  await expect.poll(() => frames.filter((f) => f.type === "save").length).toBe(2);
  send({ type: "saved" });
  await expect(terminal.getByText(/上次保存/)).toBeVisible();
  const before = reads();
  await terminal.getByRole("button", { name: "保存并关闭" }).click();
  await expect.poll(() => frames.filter((f) => f.type === "save").length).toBe(3);
  send({ type: "saved" });
  await expect.poll(() => frames.at(-1)?.type).toBe("close");
  send({ type: "saved" });
  await expect(terminal.getByRole("status")).toHaveText("正在保存并关闭…");
  send({ type: "closed" });
  await expect(panel).toBeVisible();
  await expect.poll(reads).toBeGreaterThan(before);
  expect(connections).toHaveLength(1);
});

test("unexpected disconnect requires explicit reconnect without replay", async ({ page }) => {
  const { terminal, frames, connections, send } = await openTerminal(page);
  // Re-enabling xterm also emits resize frames, which may follow the keystroke.
  const sent = frames.length;
  await page.keyboard.type("x");
  await expect.poll(() => frames.slice(sent)).toContainEqual({ type: "input", data: "x" });
  await connections[0].close();
  await expect(terminal.getByRole("alert")).toContainText("最近的修改可能未保存");
  expect(connections).toHaveLength(1);
  await terminal.getByRole("button", { name: "重新连接" }).click();
  await expect(terminal.getByRole("status")).toHaveText("已连接");
  expect(connections).toHaveLength(2);
  expect(frames.filter((f) => f.type === "input")).toHaveLength(1);
  send({ type: "error", code: "SESSION_BUSY" });
  await expect(terminal.getByRole("alert")).toContainText("会话正忙");
  await terminal.getByRole("button", { name: "返回资源面板" }).click();
  await expect(terminal).toHaveCount(0);
});

test("requires an idle running guest before opening a terminal", async ({ page }) => {
  const { panel, update, refresh } = await visit(page, { ...guest, state: "paused" });
  const open = panel.getByRole("button", { name: "打开终端" });
  await expect(open).toHaveCount(0);
  update({ ...guest, busy: true });
  await refresh.click();
  await expect(open).toBeDisabled();
  update({ ...guest, state: "released" });
  await refresh.click();
  await expect(open).toHaveCount(0);
});

test("failed preflight keeps the shell available to repair /work", async ({ page }) => {
  const { terminal, frames, send } = await openTerminal(page);
  await terminal.getByRole("button", { name: "保存并关闭" }).click();
  await expect.poll(() => frames.at(-1)?.type).toBe("save");
  send({ type: "error", code: "CHECKPOINT_FAILED" });
  await expect(terminal.getByRole("alert")).toContainText("工作区保存失败");
  await expect(terminal.getByRole("button", { name: "仍然断开" })).toBeVisible();
  // Re-enabling xterm also emits resize frames, which may follow the keystroke.
  const sent = frames.length;
  await page.keyboard.type("x");
  await expect.poll(() => frames.slice(sent)).toContainEqual({ type: "input", data: "x" });
  expect(frames.filter((f) => f.type === "close")).toHaveLength(0);
});

test("shows an unconfirmed stop without claiming the final files were saved", async ({ page }) => {
  const { terminal, send, connections } = await openTerminal(page);
  send({ type: "error", code: "TERMINAL_STOP_UNKNOWN" });
  await expect(terminal.getByRole("alert")).toContainText("无法确认终端已退出");
  await expect(terminal.getByRole("status")).toHaveText("已断开");
  expect(connections).toHaveLength(1);
  await terminal.getByRole("button", { name: "返回资源面板" }).click();
  await expect(terminal).toHaveCount(0);
});

test("closing a direct volume terminal does not trigger an implicit save", async ({ page }) => {
  const { terminal, frames, send } = await openTerminal(page, true);
  await expect(terminal.getByRole("button", { name: "保存离线副本" })).toBeVisible();
  await terminal.getByRole("button", { name: "关闭终端" }).click();
  await expect.poll(() => frames.at(-1)?.type).toBe("close");
  expect(frames.some((frame) => frame.type === "save")).toBe(false);
  send({ type: "closed" });
  await expect(terminal).toHaveCount(0);
});
