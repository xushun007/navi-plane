import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import {
  ensureEnvironment,
  parseEnvironment,
} from "../../apps/agent-server/src/sandbox/environment.ts";
import { cloudSession, type Guest } from "../../apps/agent-server/src/sandbox/session.ts";
import { syncInputsCommand } from "../../apps/agent-server/src/sandbox/transfer.ts";
import { type Step, step } from "../../packages/protocol/src/public.ts";

const definition = { id: "reports", version: "1", check: "check-only", prepare: "install-only" };
const environment = parseEnvironment(JSON.stringify(definition));
if (!environment) throw Error();
const config = {
  apiUrl: "https://api.example.org",
  domain: "example.org",
  apiKey: "cloud-key",
  template: "test",
  maxConcurrent: 1,
  idleSeconds: 600,
  allowInternet: false,
  environment,
  agenticFS: { volume: "test" },
};
const empty = { files: [], directories: [] };
const ok = { exitCode: 0, stdout: "sensitive output", stderr: "sensitive failure" };
function guest(run: Guest["run"], reused = false): Guest {
  return { run, reused, upload: vi.fn(), renew: vi.fn(), close: vi.fn() };
}
it("pins definitions without publishing scripts or credentials", () => {
  const env = {
    MODEL_NAME: "test",
    MODEL_BASE_URL: "https://example.org",
    MODEL_API_KEY: "model-key",
    NAVI_DEFAULT_SANDBOX: "true",
    SANDBOX_PROVIDER: "e2b",
    SANDBOX_API_KEY: config.apiKey,
    SANDBOX_DOMAIN: config.domain,
    SANDBOX_API_URL: config.apiUrl,
  };
  const build = (spec: typeof definition) =>
    loadRegistry({ ...env, SANDBOX_ENVIRONMENT: JSON.stringify(spec) });
  const current = build(definition).capabilities;
  const target = current.target;
  if (!target) throw Error();
  expect(JSON.stringify(current)).not.toMatch(/check-only|install-only|cloud-key|model-key/);
  for (const change of [{ version: "2" }, { prepare: "new-command" }, { check: "new-probe" }])
    expect(build({ ...definition, ...change }).resolve(target)).toBeNull();
  expect(loadRegistry(env).resolve(target)).toBeNull();
  expect(() => parseEnvironment(JSON.stringify({ ...definition, key: "secret" }))).toThrow(
    /^Invalid SANDBOX_ENVIRONMENT definition$/,
  );
});
it("prepares an isolated Python project on two cold guest directories and checks a warm one without reinstalling", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "navi-env-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const host of ["a", "b"]) {
    const dir = join(root, host);
    const spec = parseEnvironment(
      JSON.stringify({
        ...definition,
        prepare: `test -z "$MODEL_API_KEY"; /usr/bin/python3 -m venv --without-pip '${dir}'; printf 'answer=42' > '${dir}/report.py'`,
        check: `test -x '${dir}/bin/python' || exit 10; cd '${dir}'; bin/python -c 'import report; assert report.answer==42'`,
      }),
    );
    if (!spec) throw Error();
    const run = vi.fn<Guest["run"]>((cmd, opts) => {
      expect(opts.user).toBe("user");
      const result = spawnSync("/bin/sh", ["-c", cmd], {
        cwd: opts.cwd,
        env: { MODEL_API_KEY: "not-for-guest" },
      });
      return Promise.resolve({ ...ok, exitCode: result.status ?? 1 });
    });
    const steps: Step[] = [];
    for (const reused of [false, true])
      await ensureEnvironment(spec, guest(run, reused), new AbortController().signal, (s) =>
        steps.push(step.parse(s)),
      );
    expect(run).toHaveBeenCalledTimes(4);
    expect(steps.map((s) => s.environment?.state)).toEqual([
      "running",
      "running",
      "running",
      "ready",
      "running",
      "ready",
    ]);
    expect(JSON.stringify(steps)).not.toContain("sensitive");
  }
});
it.each(["probe", "install", "verify", "lost", "abort", "reuse", "ready"] as const)(
  "gates commands and never replays a failed attempt: %s",
  async (mode) => {
    const controller = new AbortController();
    let probes = 0;
    const run = vi.fn<Guest["run"]>(async (cmd) => {
      if (
        cmd === syncInputsCommand() ||
        cmd.includes("/proc/self/mountinfo") ||
        cmd === "user-command"
      )
        return ok;
      if (cmd.includes("check-only")) {
        probes++;
        return {
          ...ok,
          exitCode: mode === "probe" ? 2 : probes === 1 ? 10 : mode === "verify" ? 3 : 0,
        };
      }
      if (mode === "lost") throw Error("private diagnostic");
      if (mode === "abort") controller.abort();
      return { ...ok, exitCode: mode === "install" ? 1 : 0 };
    });
    const events: Step[] = [];
    const session = cloudSession(
      config,
      controller.signal,
      async () => guest(run, mode === "reuse"),
      {
        sessionId: randomUUID(),
        report: vi.fn(),
        reportEnvironment: (s) => events.push(step.parse(s)),
      },
    );
    try {
      for (let i = 0; i < 2; i++) {
        const task = session.run("user-command", empty, []);
        if (mode === "ready") await task;
        else await expect(task).rejects.toThrow();
      }
      const commands = run.mock.calls.map(([cmd]) => cmd);
      expect(commands.filter((c) => c.includes("install-only"))).toHaveLength(
        ["probe", "reuse"].includes(mode) ? 0 : 1,
      );
      expect(commands.filter((c) => c === "user-command")).toHaveLength(mode === "ready" ? 2 : 0);
      expect(events.at(-1)?.environment?.state).toBe(
        mode === "lost"
          ? "unknown"
          : mode === "abort"
            ? "cancelled"
            : mode === "ready"
              ? "ready"
              : "failed",
      );
      expect(JSON.stringify(events)).not.toMatch(/sensitive|private diagnostic|install-only/);
    } finally {
      await session.close();
    }
  },
);
