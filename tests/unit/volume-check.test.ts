import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bindVolume } from "../../apps/agent-server/src/sandbox/agenticfs.ts";
import { volumeCommands } from "../../scripts/volume-check.ts";

it("checks real Git worktrees and rejects altered contents before cleanup", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "navi-volume-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const run = (script: string) =>
    execFileSync("/bin/sh", [], {
      stdio: "pipe",
      input: script
        .replaceAll("/mnt/data", root)
        .replace("test ! -x /mnt/navi", "true")
        .replace('test "$(id -u)" != 0', "true"),
    });
  const marker = randomUUID();
  const [before, after] = volumeCommands(marker);
  run(before);
  run(after);
  run(before);
  appendFileSync(join(root, `navi-check-${marker}/repo/untracked`), "changed");
  expect(() => run(after)).toThrow();
});
it("binds only the validated session subdirectory behind a private parent", () => {
  const id = randomUUID();
  const setup = bindVolume(id);
  expect(setup).toContain("chmod 700 /mnt/navi");
  expect(setup).toContain(`dir=/mnt/navi/volume/${id.replaceAll("-", "")}`);
  expect(setup).toContain('test ! -L "$dir"');
  expect(setup).toContain('mount --bind "$dir" /mnt/data');
  expect(() => bindVolume("../other")).toThrow();
});
