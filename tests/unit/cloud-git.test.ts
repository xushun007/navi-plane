import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { prepareGit } from "../../apps/agent-server/src/sandbox/git.ts";
import { cloudSession, type Guest } from "../../apps/agent-server/src/sandbox/session.ts";
import { captureCommand, syncInputsCommand } from "../../apps/agent-server/src/sandbox/transfer.ts";

const source = {
  repo: "https://github.com/example/demo.git",
  branch: "work/one",
  baseCommit: "a".repeat(40),
};

it("uses a pinned linked worktree, preserves edits and local commits offline, and rejects mismatches", ({
  onTestFinished,
}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "navi-git-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream");
  const tree = join(root, "repo");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git(root, "init", "-q", upstream);
  writeFileSync(join(upstream, "file"), "first");
  git(upstream, "add", "file");
  git(upstream, "commit", "-qm", "first");
  const pinned = { ...source, baseCommit: git(upstream, "rev-parse", "HEAD") };
  writeFileSync(join(upstream, "file"), "second");
  git(upstream, "commit", "-qam", "second");
  // Replace only the fixture mount and transport. No public network or cloud credentials.
  function run(input = pinned, mount = root) {
    const script = prepareGit(input)
      .replaceAll("/work", mount)
      .replace("GIT_ALLOW_PROTOCOL=https", "GIT_ALLOW_PROTOCOL=file")
      .replace(source.repo, `file://${upstream}`);
    execFileSync("/bin/sh", [], { input: script, stdio: "pipe" });
  }
  symlinkSync(upstream, tree);
  expect(() => run()).toThrow();
  rmSync(tree);
  expect(() => run(source)).toThrow();
  run();
  expect(readFileSync(join(tree, "file"), "utf8")).toBe("first");
  expect(git(tree, "branch", "--show-current")).toBe(source.branch);
  expect(git(tree, "rev-parse", "--git-common-dir")).toBe(join(root, ".navi-git"));
  const sibling = mkdtempSync(join(root, "peer-"));
  const peer = { ...pinned, branch: "work/two" };
  run(peer, sibling);
  const other = join(sibling, "repo");
  expect(git(other, "rev-parse", "HEAD")).toBe(pinned.baseCommit);
  writeFileSync(join(other, "file"), "independent");
  renameSync(upstream, join(root, "offline"));
  writeFileSync(join(tree, "file"), "local");
  git(tree, "commit", "-qam", "local");
  writeFileSync(join(tree, "file"), "dirty");
  run();
  expect(() => run({ ...pinned, branch: "other" })).toThrow();
  expect(() => run({ ...pinned, baseCommit: git(tree, "rev-parse", "HEAD") })).toThrow();
  expect(() => run({ ...pinned, repo: "https://github.com/example/other" })).toThrow();
  expect(readFileSync(join(tree, "file"), "utf8")).toBe("dirty");
  expect(git(tree, "show", "HEAD:file")).toBe("local");
  run(peer, sibling);
  expect(readFileSync(join(other, "file"), "utf8")).toBe("independent");
  expect(git(other, "show", "HEAD:file")).toBe("first");
});

const state = { files: [], directories: [] };
const ok = { stdout: "", stderr: "", exitCode: 0 };
const storage = {
  accessPoint: "ap",
  role: "role",
  vpcId: "vpc",
  securityGroupId: "group",
  vSwitchId: "switch",
};
function fixture(mode = "ok", allowedDomains = ["github.com"], mounted = true) {
  const guest = {
    upload: vi.fn<Guest["upload"]>().mockResolvedValue(undefined),
    renew: vi.fn<Guest["renew"]>().mockResolvedValue(undefined),
    close: vi.fn<Guest["close"]>().mockResolvedValue(undefined),
    run: vi.fn<Guest["run"]>(async (command) => {
      if (command === captureCommand()) return { ...ok, stdout: JSON.stringify(state) };
      if (command === prepareGit(source)) {
        if (mode === "lost") throw new Error("connection dropped");
        if (mode === "error") return { ...ok, stderr: "raw provider failure", exitCode: 1 };
      }
      return ok;
    }),
  };
  const create = vi.fn(async () => guest);
  const session = cloudSession(
    {
      apiKey: "test",
      apiUrl: "https://example.org",
      domain: "example.org",
      template: "test",
      allowInternet: false,
      allowedDomains,
      agenticFS: mounted ? storage : undefined,
      idleSeconds: 600,
      maxConcurrent: 1,
    },
    new AbortController().signal,
    create,
    { sessionId: "test", workspaceGit: source, report: vi.fn() },
  );
  return { session, create, guest };
}
it("prepares Git lazily as user before the first command on each cloud connection", async ({
  onTestFinished,
}) => {
  const { session, create, guest } = fixture();
  onTestFinished(() => session.close());
  expect(create).not.toHaveBeenCalled();
  await session.run("first", state, []);
  await session.run("next", state, []);
  await session.reset();
  await session.run("reconnect", state, []);
  expect(guest.run.mock.calls.map(([command]) => command)).toEqual([
    syncInputsCommand(),
    prepareGit(source),
    "first",
    expect.stringContaining("/proc/self/mountinfo"),
    "next",
    syncInputsCommand(),
    prepareGit(source),
    "reconnect",
  ]);
  expect(guest.run.mock.calls[1][1].user).toBe("user");
});
it.each(["blocked", "unmounted"])("rejects %s cloud Git before guest creation", async (mode) => {
  const { create, session } = fixture(
    "ok",
    mode === "blocked" ? ["example.org"] : undefined,
    mode !== "unmounted",
  );
  await expect(session.run("write", state, [])).rejects.toThrow("restore");
  expect(create).not.toHaveBeenCalled();
});
it.for(["error", "lost"])(
  "never launches or replays a command after Git setup %s",
  async (mode, { onTestFinished }) => {
    const { session, guest } = fixture(mode);
    onTestFinished(() => session.close());
    const first = session.run("write", state, []);
    if (mode === "error")
      await expect(first).resolves.toMatchObject({
        exitCode: 1,
        stderr: expect.stringMatching(/^Git workspace unavailable/),
        state,
      });
    else await expect(first).rejects.toThrow("restore");
    await expect(session.run("retry", state, [])).rejects.toThrow();
    expect(guest.run).toHaveBeenCalledTimes(2);
  },
);
