import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it.each([
  { args: [], message: "缺少 AgenticFS 配置" },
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
