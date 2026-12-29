import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

it("accepts an opaque bind root only with the pinned identity for this session", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "navi-opaque-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const id = randomUUID();
  const proof = join(dir, `.navi-volume-${id.replaceAll("-", "")}`);
  const mount = "11 1 0:42 / /work rw - nfs server rw";
  const parent = "10 1 0:42 / /mnt/navi/volume rw - nfs server rw";
  function verify(sid = id, rows = [mount, parent], owner = "0:444") {
    const check = mountCheck({ volume: "team" }, "/work", sid)
      .replace("test ! -x /mnt/navi", "true")
      .replace("test ! -w /", "true")
      .replaceAll("/work", dir)
      .replaceAll("/.navi-volume-", `${dir}/.navi-volume-`)
      .replace("/proc/self/mountinfo", "/dev/stdin")
      .replace(/\$\(\/usr\/bin\/stat -c '%u:%a' [^)]+\)/, owner);
    execFileSync("/bin/sh", ["-c", check], {
      stdio: "pipe",
      input: rows.join("\n").replaceAll("/work", dir),
    });
  }
  expect(() => verify()).toThrow();
  const stamp = execFileSync("/usr/bin/stat", ["-c", "%d:%i", dir]);
  writeFileSync(proof, stamp);
  verify();
  expect(() => verify(randomUUID())).toThrow();
  expect(() => verify(id, undefined, "1000:444")).toThrow();
  expect(() => verify(id, undefined, "0:666")).toThrow();
  for (const rows of [
    [mount, parent, parent],
    [mount, parent, mount.replace("/work", "/work/sub")],
    [mount.replace("0:42", "0:45"), parent],
    [mount.replace(" / ", " /other "), parent],
    [mount, parent.replace(" / ", " /other ")],
  ])
    expect(() => verify(id, rows)).toThrow();
  writeFileSync(proof, "1:2");
  expect(() => verify()).toThrow();
  rmSync(proof);
  writeFileSync(join(dir, "fake"), stamp);
  symlinkSync(join(dir, "fake"), proof);
  expect(() => verify()).toThrow();
});
