import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";

it("requires consent and clean HEAD, stops on nonzero exits or workspace drift, and emits no script output", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "navi-check-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "--template=");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: "test", build: "build" } }),
  );
  writeFileSync(
    join(root, "pnpm"),
    `#!/bin/sh
echo PRIVATE
test -z "$MODEL_API_KEY" || exit 6
if [ "$3" = "test" ]; then
  case "$(cat fixture)" in
    fail) exit 8 ;;
    drift) echo changed > drift ;;
  esac
fi
exit 0
`,
    { mode: 0o755 },
  );
  function fixture(value: string) {
    writeFileSync(join(root, "fixture"), value);
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "fixture",
    );
  }
  const verify = (trusted = true) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/verify-delivery.ts",
        "--root",
        root,
        ...(trusted ? ["--trusted"] : []),
      ],
      {
        encoding: "utf8",
        env: { PATH: root + delimiter + process.env.PATH, MODEL_API_KEY: "PRIVATE" },
      },
    );
  fixture("pass");
  expect(verify(false).status).toBe(2);
  const success = verify();
  expect(success.status).toBe(0);
  expect(success.stdout + success.stderr).not.toContain("PRIVATE");
  expect(JSON.parse(success.stdout)).toMatchObject({
    commit: git("rev-parse", "HEAD"),
    passed: true,
    checks: [
      { name: "test", exitCode: 0 },
      { name: "build", exitCode: 0 },
    ],
  });
  fixture("fail");
  const failure = verify();
  expect(failure.status).toBe(1);
  expect(JSON.parse(failure.stdout)).toMatchObject({
    passed: false,
    checks: [{ name: "test", exitCode: 8 }],
  });
  fixture("drift");
  const drift = verify();
  expect(drift.status).toBe(1);
  expect(JSON.parse(drift.stdout)).toMatchObject({
    passed: false,
    checks: [{ name: "test", exitCode: 0, unchanged: false }],
  });
  expect(verify().status).toBe(2);
}, 20000);
