import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bashSession, bashTools } from "../../apps/agent-server/src/tools/bash/bash.ts";
import {
  fileChanges,
  type ShellChanges,
  toolFailure,
} from "../../apps/agent-server/src/tools/bash/bash-display.ts";

it("runs virtual pipelines, serializes writes and persists only successful edits", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-shell-"));
  try {
    const signal = new AbortController().signal;
    const scratch = bashSession(cwd, [], signal);
    expect(await scratch("echo scratch > /tmp/probe && cat /tmp/probe")).toMatchObject({
      stdout: "scratch\n",
      exitCode: 0,
    });
    expect((await scratch("cat /tmp/probe")).exitCode).not.toBe(0);
    const bash = bashSession(cwd, [{ name: "rows.csv", text: "A,12\nB,30\n" }], signal);
    const commits: ShellChanges[] = [];
    const capture = (changes: ShellChanges) => commits.push(changes);
    const [a, b] = await Promise.all([
      bash("mkdir data; awk -F, '{s+=$2} END {print s}' /input/rows.csv > data/result", capture),
      bash("cat data/result", capture),
    ]);
    expect(a.exitCode).toBe(0);
    expect(b.stdout).toBe("42\n");
    expect((await bash("echo nope >data/result; false", capture)).exitCode).not.toBe(0);
    expect(commits).toEqual([
      { changesTotal: 1, changes: [{ name: "data/result", kind: "created" }] },
      { changesTotal: 0, changes: [] },
    ]);
    expect((await bashSession(cwd, [], signal)("cat data/result")).stdout).toBe("42\n");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
it("keeps host files, node programs and credentials outside Bash and respects cancellation", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-shell-"));
  try {
    await writeFile(join(cwd, "private"), "hidden");
    const controller = new AbortController();
    const bash = bashSession(cwd, [], controller.signal);
    const result = await bash(
      `cat ${cwd}/private; which sudo; which curl; echo "$MODEL_API_KEY"; false`,
    );
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr).toContain("No such file");
    expect(
      (
        await bash(`js-exec -c 'console.log(require("fs").existsSync("${cwd}/private"))'`)
      ).stdout.trim(),
    ).toBe("false");
    expect(
      (await bash(`python3 -c 'import os;print(os.path.exists("${cwd}/private"))'`)).stdout.trim(),
    ).toBe("False");
    const running = bash("while true; do :; done");
    controller.abort();
    await expect(running).rejects.toThrow();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("only mounts explicitly granted reference snapshots and blocks edits", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-check-"));
  const refs = await mkdtemp(join(tmpdir(), "navi-refs-"));
  try {
    await writeFile(join(refs, "README.md"), "reference");
    const signal = new AbortController().signal;
    const execute = bashSession(cwd, [], signal, refs);
    expect((await execute("cat /repos/README.md")).stdout).toBe("reference");
    expect((await execute("echo test >/repos/README.md")).exitCode).not.toBe(0);
    expect((await execute("cat /repos/README.md")).stdout).toBe("reference");
    expect((await bashSession(cwd, [], signal)("cat /repos/README.md")).exitCode).not.toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(refs, { recursive: true, force: true });
  }
});

it("redacts likely credentials and bounds command and result previews", async () => {
  const { commandPreview, bashOutput } = await import(
    "../../apps/agent-server/src/tools/bash/bash-display.ts"
  );
  expect(commandPreview({ command: "echo MODEL_API_KEY=unsafe" })).not.toContain("unsafe");
  const preview = bashOutput([
    {
      type: "text",
      text: JSON.stringify({
        exitCode: 127,
        stdout: "Hi ".repeat(1000),
        stderr: "Authorization: Bearer unsafe",
      }),
    },
  ]);
  expect(preview.exitCode).toBe(127);
  expect(preview.stdout).toContain("已截断");
  expect(preview.stderr).not.toContain("unsafe");
});

it("executes Python and QuickJS in the virtual workspace without native programs", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-language-"));
  try {
    const exec = bashSession(cwd, [], new AbortController().signal);
    expect(await exec("python3 -c 'print(sum(range(101)))'")).toMatchObject({
      exitCode: 0,
      stdout: "5050\n",
    });
    expect(await exec("js-exec -c 'console.log(7 * 6)'")).toMatchObject({
      exitCode: 0,
      stdout: "42\n",
    });
    for (const command of ["which sudo", "which curl", "which rm", "node -e 1"])
      expect((await exec(command)).exitCode).not.toBe(0);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}, 15000);

it("persists printf output and reads it through awk and jq under the worker permissions", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-printf-"));
  try {
    const signal = new AbortController().signal;
    const exec = bashSession(cwd, [], signal);
    expect(
      await exec(
        `mkdir result; printf '%s\\n' '{"total":42}' >result/data.json; wc -c <result/data.json`,
      ),
    ).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "13\n",
    });
    expect(
      await bashSession(
        cwd,
        [],
        signal,
      )(`jq '.total' result/data.json | awk '{printf "%d\\n", $1 + 1}'`),
    ).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "43\n",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("limits committed path previews without leaking secrets, hidden paths or file content", () => {
  expect(toolFailure("Duplicate filename. PRIVATE")).toBe("同名文件已暂存，内容不同。");
  expect(toolFailure("Unknown: PRIVATE")).toBeUndefined();
  const before: [string, string][] = [
    ["/work/src/main.tsx", "before"],
    ["/work/old", "gone"],
  ];
  const after: [string, string][] = [
    ["/work/src/main.tsx", "after"],
    ["/work/.env", "hidden"],
    ["/work/secret.txt", "hidden"],
    ["/work/id_rsa", "hidden"],
    ["/work/dir/../unsafe", "hidden"],
    ["/work/hid\nden", "hidden"],
  ];
  for (let i = 0; i < 10; i++) after.push([`/work/${i}.css`, "content"]);
  const summary = fileChanges(before, after);
  expect(summary.changesTotal).toBe(17);
  expect(summary.changes).toEqual([
    { name: "src/main.tsx", kind: "modified" },
    { name: "old", kind: "deleted" },
    ...Array.from({ length: 6 }, (_, i) => ({ name: `${i}.css`, kind: "created" })),
  ]);
});

it("associates direct Bash changes only with an explicit call ID", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-call-"));
  try {
    const changes = new Map<string, ShellChanges>();
    const {
      tools: [bash],
    } = bashTools(cwd, [], new AbortController().signal, "", false, () => {}, changes);
    const result = await bash.invoke({ command: "echo one > first.txt" }, { callId: "first" });
    expect(result.isError).toBe(false);
    expect((await bash.invoke({ command: "echo two > second.txt" })).isError).toBe(false);
    expect([...changes.keys()]).toEqual(["first"]);
    expect(changes.get("first")?.changes).toEqual([{ name: "first.txt", kind: "created" }]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
