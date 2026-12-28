import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("binds delivery to a reviewed Git tree, separates commit, push and draft PR, and refuses drift", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "navi-delivery-test-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, "remote.git");
  const cwd = join(root, "work");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { env, encoding: "utf8", cwd: root }).trim();
  git("init", "-q", "--bare", bare);
  git("init", "-q", "-b", "main", cwd);
  const local = (...args: string[]) => git("-C", cwd, ...args);
  local("config", "user.name", "Fixture");
  local("config", "user.email", "fixture@example.org");
  local("remote", "add", "origin", "https://github.com/example/repo.git");
  const file = join(cwd, "report.txt");
  writeFileSync(file, "base");
  local("add", "report.txt");
  local("commit", "-qm", "base");
  local("push", "-q", bare, "main");
  local("update-ref", "refs/navi/base", "HEAD");
  local("switch", "-qc", "navi/task");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  // Strict offline adapters. Only the push transport and GitHub API are substituted.
  writeFileSync(
    join(root, "git"),
    `#!/bin/sh
set -eu
if [ "$1" = push ]; then
  test "$2" = --porcelain && test "$3" = --no-follow-tags && test "$4" = --recurse-submodules=no && test "$5" = https://github.com/example/repo.git || exit 1
  exec "$REAL" push --porcelain --no-follow-tags --recurse-submodules=no "$BARE" "$6"
fi
exec "$REAL" "$@"
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(root, "gh"),
    `#!/bin/sh
set -eu
test "$1 $2 $3" = "api --hostname github.com"
case "$4" in
 repos/example/repo) echo main;;
 repos/example/repo/git/ref/heads/*) "$REAL" -C "$BARE" rev-parse "refs/heads/\${4#*/heads/}";;
 repos/example/repo/pulls)
   test "$5 $6 $7 $8 $9 \${10}" = "--method POST -f head=navi/task -f base=main"
   test "\${16}" = "draft=true"
   echo 23;;
 *) exit 1;;
esac
`,
    { mode: 0o700 },
  );
  function cli(...args: string[]) {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/git-delivery.ts", ...args, "--root", cwd, "--base", "main"],
      { env: { ...env, PATH: `${root}:${env.PATH}`, REAL: real, BARE: bare }, encoding: "utf8" },
    );
    return { status: result.status, out: result.stdout, err: result.stderr };
  }
  function review() {
    const { out, status, err } = cli("review");
    expect(status, err).toBe(0);
    expect(out).toContain("+selected");
    expect(out).not.toContain("unstaged-edit");
    const key = out.match(/Review ID: ([a-f0-9]{64})/)?.[1];
    if (!key) throw Error("Review ID missing");
    return key;
  }
  writeFileSync(file, "selected");
  local("add", "report.txt");
  const key = review();
  const commit = () => cli("commit", "--approve", key, "--title", "feat: deliver report");
  writeFileSync(file, "changed");
  local("add", "report.txt");
  expect(commit().err).toContain("expired");
  writeFileSync(file, "selected");
  local("add", "report.txt");
  writeFileSync(file, "unstaged-edit");
  expect(commit().status).toBe(0);
  expect(local("show", "HEAD:report.txt")).toBe("selected");
  expect(local("diff")).toContain("unstaged-edit");
  expect(cli("push", "--approve", key).err).toContain("expired");
  const approved = review();
  const pr = () => cli("pr", "--approve", approved, "--title", "Report");
  expect(pr().status).toBe(1);
  expect(cli("push", "--approve", approved).status).toBe(0);
  expect(git("-C", bare, "rev-parse", "refs/heads/navi/task")).toBe(local("rev-parse", "HEAD"));
  expect(pr().out.trim()).toBe("https://github.com/example/repo/pull/23");
  git("-C", bare, "update-ref", "refs/heads/main", local("rev-parse", "HEAD"));
  expect(pr().err).toContain("base changed");
  writeFileSync(join(cwd, ".env"), "sensitive-fixture");
  local("add", ".env");
  expect(cli("review").err).toContain("Sensitive path");
  local("remote", "set-url", "origin", "https://fixture-secret@github.com/example/repo.git");
  expect(cli("review").err).not.toContain("fixture-secret");
}, 25000);
