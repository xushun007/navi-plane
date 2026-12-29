import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { bashSession } from "../../apps/agent-server/src/tools/bash/bash.ts";
import { mountSource } from "../../apps/agent-server/src/tools/bash/github-download.ts";
import { transfers } from "../../apps/agent-server/src/tools/tool-progress.ts";

it("only allows explicit public sources unless this session can choose a repository", async () => {
  const base = await mkdtemp(join(tmpdir(), "navi-public-"));
  const cwd = join(base, "first", "workspace");
  await mkdir(cwd, { recursive: true });
  const signal = new AbortController().signal;
  const sha = "1".repeat(40);
  const hosts: string[] = [];
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    expect(options.redirect).toBe("error");
    expect(options.credentials).toBe("omit");
    hosts.push(new URL(url).hostname);
    if (url.endsWith("/commits/HEAD")) return new Response(sha);
    if (url.includes("/contents/")) return Response.json([{ name: "README.md", type: "file" }]);
    return new Response("public fixture");
  });
  vi.stubGlobal("fetch", fetch);
  try {
    const limited = bashSession(cwd, [], signal, undefined, "介绍一下项目");
    expect((await limited("github-download example/fixture README.md")).exitCode).toBe(1);
    const shell = bashSession(cwd, [], signal, undefined, "介绍一下项目", true);
    for (const input of [
      "http://localhost/test",
      "example/fixture ../../other",
      "example/fixture .env",
      "example/fixture x; curl",
      "example/fixture?query=x",
    ]) {
      expect((await shell(`github-download ${input}`)).exitCode).toBe(1);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect((await shell("github-list example/fixture")).stdout).toContain("README.md");
    expect((await shell("github-download example/fixture README.md")).stdout).toContain(sha);
    expect((await shell("cat /repos/example/fixture/README.md")).stdout).toBe("public fixture");
    expect(new Set(hosts)).toEqual(new Set(["api.github.com", "raw.githubusercontent.com"]));
    const next = join(base, "next", "workspace");
    await cp(cwd, next, { recursive: true });
    const resumed = bashSession(next, [], signal, undefined, "继续");
    expect((await resumed("cat /repos/example/fixture/README.md")).stdout).toBe("public fixture");
    const other = join(base, "other", "workspace");
    await mkdir(other, { recursive: true });
    expect(
      (
        await bashSession(
          other,
          [],
          signal,
          undefined,
          "继续",
        )("cat /repos/example/fixture/README.md")
      ).exitCode,
    ).not.toBe(0);
  } finally {
    vi.unstubAllGlobals();
    await rm(base, { recursive: true, force: true });
  }
});

it("keeps a single SDK read pending while reporting real download progress", async () => {
  const transfer = transfers();
  async function* model() {
    await Promise.resolve();
    transfer.received();
    yield "complete";
  }
  const events = [];
  for await (const event of transfer.observe(model())) events.push(event);
  expect(events).toEqual([null, "complete"]);
});

it("mounts only the pinned archive and blocks a mismatched commit before model invocation", async () => {
  const home = await mkdtemp(join(tmpdir(), "navi-pin-"));
  const cwd = join(home, "workspace");
  const sha = "b".repeat(40);
  const dir = `fixture-${sha}`;
  await mkdir(cwd);
  await mkdir(join(home, dir));
  await writeFile(join(home, dir, "README.md"), "revision B");
  const archive = execFileSync("tar", ["-czf", "-", "-C", home, dir]);
  const fetch = vi.fn(async () => new Response(new Uint8Array(archive)));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("NAVI_DATA_DIR", join(home, "sessions"));
  try {
    const repo = "example/fixture";
    const signal = new AbortController().signal;
    const root = await mountSource(cwd, { repo, commit: sha }, signal);
    const shell = bashSession(cwd, [], signal, root);
    expect((await shell("cat /repos/example/fixture/README.md")).stdout).toBe("revision B");
    expect((await shell("echo overwritten > /repos/example/fixture/README.md")).exitCode).not.toBe(
      0,
    );
    expect(fetch).toHaveBeenCalledWith(
      `https://codeload.github.com/${repo}/tar.gz/${sha}`,
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
    const events = [];
    for await (const event of claude(
      {
        sessionId: crypto.randomUUID(),
        text: "check",
        workspaceVersion: null,
        harnessState: null,
        target: { model: "test", ref: "c".repeat(64), sandbox: true },
        pinnedSource: { repo, commit: "a".repeat(40) },
      },
      new AbortController(),
      { model: "test", key: "fixture-only", baseURL: "http://127.0.0.1:1", sandbox: true },
    ))
      events.push(event);
    expect(events).toEqual([{ type: "error", reason: "source_unavailable" }]);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
