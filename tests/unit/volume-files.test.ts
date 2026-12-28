import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { volumeCommand } from "../../apps/agent-server/src/sandbox/volume-files.ts";
import { volumeReply } from "../../packages/protocol/src/internal.ts";

it("pins reads to visible regular files, excludes Git metadata and invalidates changed versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-volume-"));
  const name = "repo/含 ' 空格.txt";
  function read(path?: string) {
    const script = volumeCommand({ volume: "test" }, path)
      .split("'NAVI_VOLUME'\n")[1]
      .split("\nNAVI_VOLUME")[0]
      .replace('"/mnt/data"', JSON.stringify(root));
    return volumeReply.parse(
      JSON.parse(execFileSync("python3", ["-I", "-S", "-"], { input: script, encoding: "utf8" })),
    );
  }
  try {
    await mkdir(join(root, "repo"));
    await mkdir(join(root, ".navi-git"));
    await writeFile(join(root, "repo/.git"), "gitdir: hidden");
    await writeFile(join(root, name), "data");
    await writeFile(join(root, ".navi-git/token"), "private");
    await symlink(".navi-git", join(root, "alias"));
    await link(join(root, ".navi-git/token"), join(root, "link"));
    const list = read();
    if (list.state !== "list") throw Error();
    expect(list.entries.map((e) => e.path)).toEqual(["repo", name]);
    expect(list.skipped).toBe(2);
    expect(read(name)).toEqual({ state: "file", content: "ZGF0YQ==", revision: list.revision });
    for (const path of ["repo/.git", "alias/token", "link", ".navi-git/token"])
      expect(read(path).state).toBe("missing");
    expect(() => volumeCommand({ volume: "test" }, "../secret")).toThrow();
    await writeFile(join(root, name), "changed");
    expect(read(name)).not.toMatchObject({ revision: list.revision });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
