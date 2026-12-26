import { strToU8, zipSync } from "fflate";
import { afterEach, expect, it, vi } from "vitest";
import { inspectSkill } from "../../apps/agent-server/src/capabilities/github.ts";
import {
  readArchive,
  reviewPackage,
} from "../../apps/agent-server/src/capabilities/skill-package.ts";

const content = "---\nname: portable\ndescription: Portable guide\n---\nRead references/example.md";
const files = [
  { path: "references/example.md", content: "示例" },
  { path: "assets/data.csv", content: "a,b" },
];
const zip = (input: Record<string, Uint8Array>) => Buffer.from(zipSync(input)).toString("base64");
const main = { "SKILL.md": strToU8(content) };
afterEach(() => vi.unstubAllGlobals());

it("normalizes directory, nested ZIP and GitHub tree to one version with deterministic resource ordering", async () => {
  const expected = reviewPackage(content, files);
  const entries = [{ path: "SKILL.md", content }, ...files];
  const archive = zip(
    Object.fromEntries(entries.map((f) => [`portable/${f.path}`, strToU8(f.content)])),
  );
  expect(await readArchive(archive)).toEqual(expected);
  const local = await inspectSkill({ repo: "local", path: "SKILL.md", archive });
  expect(local.commit).toBe(expected.profile.version);
  expect(reviewPackage(content, [...files].reverse())).toEqual(expected);
  expect(reviewPackage(content, [files[0]])).not.toEqual(expected);
  const commit = "d".repeat(40);
  const request = vi.fn(async (url: string) => {
    if (url.includes("/git/trees/"))
      return Response.json({
        truncated: false,
        tree: entries.map((e, i) => ({
          path: `portable/${e.path}`,
          mode: "100644",
          sha: String(i).repeat(40),
          size: Buffer.byteLength(e.content),
        })),
      });
    return new Response(entries[Number(url.at(-1))].content);
  });
  vi.stubGlobal("fetch", request);
  const remote = await inspectSkill({
    repo: "owner/repo",
    path: "portable/SKILL.md",
    includeFiles: true,
    commit,
  });
  expect(remote).toMatchObject(expected);
  expect(request).toHaveBeenCalledTimes(4);
});
it("rejects ambiguous paths, hidden files, links, malformed UTF8, nested manifests, oversized entries and damaged archives", async () => {
  for (const path of [
    "../escape",
    "/absolute",
    ".env",
    "SKILL.MD",
    "nested/SKILL.md",
    "a/../b",
    "a\\b",
  ]) {
    await expect(readArchive(zip({ ...main, [path]: strToU8("no") }))).rejects.toThrow();
  }
  for (const bytes of [
    new Uint8Array(65537),
    Uint8Array.of(0xff),
    strToU8("-----BEGIN PRIVATE KEY-----"),
  ]) {
    await expect(readArchive(zip({ ...main, "data.txt": bytes }))).rejects.toThrow();
  }
  const archive = Buffer.from(zip(main), "base64");
  const central = archive.indexOf(Buffer.from("504b0102", "hex"));
  archive.writeUInt16LE(0xa1ff, central + 40);
  await expect(readArchive(archive.toString("base64"))).rejects.toThrow();
  archive.writeUInt16LE(0, central + 40);
  archive.writeUInt32LE(0, central + 16);
  await expect(readArchive(archive.toString("base64"))).rejects.toThrow();
  expect(() =>
    reviewPackage(content, [
      { path: "foo", content: "abc" },
      { path: "FOO/bar", content: "abc" },
    ]),
  ).toThrow();
  expect(() =>
    reviewPackage(
      content,
      Array.from({ length: 9 }, (_, i) => ({ path: `file${i}`, content: "z".repeat(65536) })),
    ),
  ).toThrow();
});
