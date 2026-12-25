import { expect, it } from "vitest";
import { serviceLog } from "../../apps/agent-server/src/sandbox/services.ts";
import { systemdCommand } from "../../apps/agent-server/src/sandbox/systemd.ts";
import { serviceAction } from "../../packages/protocol/src/public.ts";

it("accepts only versioned managed ports without browser commands or process identifiers", () => {
  const request = { action: "start", port: 5173, id: "sbx-test", revision: "b".repeat(64) };
  expect(serviceAction.parse(request)).toEqual(request);
  for (const extra of [
    { pid: 123 },
    { command: "echo hello" },
    { port: 49983 },
    { port: 80 },
    { revision: "invalid" },
    { action: "restart" },
  ]) {
    expect(serviceAction.safeParse({ ...request, ...extra }).success).toBe(false);
  }
  expect(() => systemdCommand("stop", 49983)).toThrow();
  expect(() => systemdCommand("start", 5173, "bad")).toThrow();
});
it("bounds output and keeps credentials and control characters out of service logs", () => {
  const logs = serviceLog(
    "ready\nAuthorization: Bearer secretvalue\n/api?x=sensitive\n\u001b[31mhello\npassword=hidden",
  );
  expect(logs).toContain("ready");
  expect(logs).not.toContain(String.fromCharCode(27));
  expect(logs).not.toMatch(/secretvalue|sensitive|hidden/);
  expect(serviceLog("-----BEGIN PRIVATE KEY-----\nfoo")).not.toContain("foo");
  expect(serviceLog("test ".repeat(1000)).length).toBeLessThan(530);
});
