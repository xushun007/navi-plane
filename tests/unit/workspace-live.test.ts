import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verifyGit } from "../../scripts/workspace-handoff.ts";

it.each([
  { args: [], message: "缺少 AgenticFS 配置" },
  { args: ["--resume", "invalid"], message: "参数错误" },
  { args: ["--handoff", "--checkpoint-only"], message: "参数错误" },
  { args: ["--handoff-checkpoint"], message: "请配置独立的共享测试目录" },
  { args: ["--resume-checkpoint", randomUUID()], message: "请配置独立的共享测试目录" },
  { args: ["--reject-foreign", "bad"], message: "参数错误" },
  { args: ["--probe-git"], message: "参数错误" },
  {
    args: ["--checkpoint-only", "--probe-git"],
    message: "Git 验收需要已获准的 github.com 出网策略",
  },
])(
  "rejects incomplete live workspace checks before opening storage or compute: $message",
  ({ args, message }) => {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/workspace-live.ts", ...args],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          NAVI_TEST_DATABASE_URL: "invalid",
          SANDBOX_PROVIDER: "e2b",
          SANDBOX_API_KEY: "test-only",
          SANDBOX_API_URL: "https://api.example.test",
          SANDBOX_DOMAIN: "example.test",
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
  },
);

it("checks Git edits and untracked bytes in a new process without fetching or resetting", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "navi-handoff-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const marker = randomUUID();
  const repo = "https://github.com/octocat/Hello-World.git";
  const branch = `verify/${marker}`;
  const shell = (input: string) =>
    execFileSync("/bin/sh", [], {
      cwd: root,
      input,
      encoding: "utf8",
      stdio: "pipe",
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  const baseCommit = shell(`set -eu
 git init -q --template= -b ${branch} repo
 cd repo
 git remote add origin ${repo}
 printf original >README
 git add README
 git -c user.name=Test -c user.email=test@example.org commit -qm initial
 git rev-parse HEAD`).trim();
  const cmd = (write: boolean) => verifyGit(root, write, marker, { repo, branch, baseCommit });
  shell(cmd(true));
  shell(cmd(false));
  shell("printf changed > repo/navi-untracked");
  expect(() => shell(cmd(false))).toThrow();
  expect(shell("cat repo/navi-untracked")).toBe("changed");
  shell(`printf '%s' '${marker}' >repo/navi-untracked; printf wrong >repo/README`);
  expect(() => shell(cmd(false))).toThrow();
});
