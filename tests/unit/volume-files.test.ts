import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { volumeCommand } from "../../apps/agent-server/src/sandbox/volume-files.ts";
import { importProgram } from "../../apps/agent-server/src/sandbox/volume-import.ts";
import { volumeReply } from "../../packages/protocol/src/internal.ts";

it("pins reads to visible regular files, excludes Git metadata and invalidates changed versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-volume-"));
  const name = "repo/含 ' 空格.txt";
  function read(path?: string) {
    const script = volumeCommand({ volume: "test" }, path)
      .split("'NAVI_VOLUME'\n")[1]
      .split("\nNAVI_VOLUME")[0]
      .replace('"/work"', JSON.stringify(root));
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

it("publishes imports without following links, leaking temp files or overwriting names", async () => {
  const root = await mkdtemp(join(tmpdir(), "volume-import-"));
  const put = (name: string, content: string) =>
    execFileSync(
      "python3",
      ["-I", "-S", "-c", importProgram.replace('"/work"', JSON.stringify(root))],
      { input: `${JSON.stringify({ name, content })}\n`, encoding: "utf8" },
    ).trim();
  try {
    expect(put("Résumé.md", "text")).toBe("imported");
    expect(put("RÉSUMÉ.md".normalize("NFD"), "other")).toBe("conflict");
    await symlink("Résumé.md", join(root, "other.txt"));
    expect(put("other.txt", "other")).toBe("conflict");
    expect(await readFile(join(root, "Résumé.md"), "utf8")).toBe("text");
    expect(await readdir(root)).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("roots detached reads at the selected session and rejects writable mounts and linked roots", async () => {
  const parent = await mkdtemp(join(tmpdir(), "volume-read-"));
  const folder = "1".repeat(32);
  const { mountedReader } = await import("../../apps/agent-server/src/workspace/mounted.ts");
  const source = mountedReader("file.txt");
  // Stand in for a read-only filesystem only in this local Python fixture.
  function read(session: string, readonly: boolean) {
    const script = readonly
      ? source.replace("os.fstatvfs(base).f_flag & os.ST_RDONLY", "True")
      : source;
    return volumeReply.parse(
      JSON.parse(
        execFileSync("python3", ["-I", "-S", "-", parent, session], {
          input: script,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        }),
      ),
    );
  }
  try {
    await mkdir(join(parent, folder));
    await writeFile(join(parent, folder, "file.txt"), "ok");
    await symlink(folder, join(parent, "2".repeat(32)));
    expect(() => read(folder, false)).toThrow();
    expect(read(folder, true)).toMatchObject({ state: "file", content: "b2s=" });
    expect(() => read("2".repeat(32), true)).toThrow();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
