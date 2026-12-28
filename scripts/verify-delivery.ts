import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

function verify(root: string, home: string) {
  const cwd = realpathSync(root);
  const env = { PATH: process.env.PATH, HOME: home, CI: "true" };
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  if (git("rev-parse", "--show-toplevel") !== cwd) throw Error();
  const commit = git("rev-parse", "--verify", "HEAD");
  const clean = () =>
    git("rev-parse", "HEAD") === commit &&
    !git("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none");
  if (!clean()) throw Error();
  const scripts: Record<string, unknown> = JSON.parse(
    readFileSync(join(cwd, "package.json"), "utf8"),
  ).scripts;
  const required = ["test", "build"];
  if (!required.every((name) => typeof scripts[name] === "string" && scripts[name].trim()))
    throw Error();
  const checks = [];
  for (const name of required) {
    const start = Date.now();
    const result = spawnSync("pnpm", ["--config.verify-deps-before-run=false", "run", name], {
      cwd,
      env,
      stdio: "ignore",
    });
    const unchanged = clean();
    checks.push({
      name,
      exitCode: result.status,
      signal: result.signal,
      durationMs: Date.now() - start,
      unchanged,
    });
    if (result.error || result.status !== 0 || !unchanged) return { commit, checks, passed: false };
  }
  return { commit, checks, passed: true };
}

try {
  const { values } = parseArgs({
    options: { root: { type: "string" }, trusted: { type: "boolean" } },
  });
  if (!values.root || !values.trusted) throw Error();
  const home = mkdtempSync(join(tmpdir(), "navi-verify-"));
  try {
    const report = verify(values.root, home);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} catch {
  console.error(
    "Verification unavailable. Supply --root DIR --trusted for a clean, trusted Git root with pnpm test and build scripts.",
  );
  process.exitCode = 2;
}
