import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bashSession } from "../../apps/agent-server/src/bash.ts";

it("runs virtual pipelines, serializes writes and persists only successful edits", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-shell-"));
  try {
    const signal = new AbortController().signal;
    const bash = bashSession(cwd, [{ name: "rows.csv", text: "A,12\nB,30\n" }], signal);
    const [a, b] = await Promise.all([
      bash("mkdir data; awk -F, '{s+=$2} END {print s}' /input/rows.csv > data/result"),
      bash("cat data/result"),
    ]);
    expect(a.exitCode).toBe(0);
    expect(b.stdout).toBe("42\n");
    expect((await bash("echo nope >data/result; false")).exitCode).not.toBe(0);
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
      `cat ${cwd}/private; which node; which curl; echo "$MODEL_API_KEY"; false`,
    );
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr).toContain("No such file");
    const running = bash("while true; do :; done");
    controller.abort();
    await expect(running).rejects.toThrow();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
