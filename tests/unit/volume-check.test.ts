import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bindVolume, mountCheck } from "../../apps/agent-server/src/sandbox/agenticfs.ts";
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
        .replaceAll("/work", root)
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
  expect(setup).toContain('mount --bind "$dir" /work');
  expect(() => bindVolume("../other")).toThrow();
});

it("checks the actual bind source, session, device and nested mounts before file access", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "navi-mount-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const id = randomUUID();
  const parent = "10 1 0:42 /tenant /mnt/navi/volume rw - nfs server rw";
  const mount = `11 1 0:42 /tenant/${id.replaceAll("-", "")} /work rw - nfs server rw`;
  function verify(records: string[], sid: string | undefined) {
    const check = mountCheck({ volume: "team" }, "/work", sid)
      .replace("test ! -x /mnt/navi", "true")
      .replaceAll("/work", dir)
      .replace("/proc/self/mountinfo", "/dev/stdin");
    execFileSync("/bin/sh", ["-c", check], {
      stdio: "pipe",
      input: records.join("\n").replaceAll("/work", dir),
    });
  }
  verify([mount, parent], id);
  expect(() => verify([mount, parent], randomUUID())).toThrow();
  expect(() => verify([mount, parent], undefined)).toThrow();
  for (const rows of [
    [mount],
    [parent],
    [mount, parent, mount],
    [mount, parent, mount.replace("/work", "/work/nested")],
    [parent, mount.replace("0:42", "0:43")],
    [parent, mount.replace("/tenant", "/foreign")],
  ]) {
    expect(() => verify(rows, id)).toThrow();
  }
});
