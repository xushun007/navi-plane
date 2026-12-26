import { afterEach, expect, it, vi } from "vitest";
import { inspectSkill } from "../../apps/agent-server/src/capabilities/github.ts";
import { skillSource } from "../../packages/protocol/src/public.ts";

const source = { repo: "example/skills", path: "skills/guide/SKILL.md" };
const commit = "1".repeat(40);
const manifest = "---\nname: guide\ndescription: Read me\n---\nVerify the result";
const file = (raw: string) =>
  Response.json({
    type: "file",
    path: source.path,
    size: Buffer.byteLength(raw),
    encoding: "base64",
    content: Buffer.from(raw).toString("base64"),
  });
afterEach(() => vi.unstubAllGlobals());
it("resolves HEAD once, pins the approved file and sends no credentials", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(commit))
    .mockResolvedValueOnce(file(manifest));
  vi.stubGlobal("fetch", request);
  const result = await inspectSkill(source);
  expect(result.commit).toBe(commit);
  expect(result.profile.name).toBe("guide");
  expect(request.mock.calls[1][0]).toBe(
    `https://api.github.com/repos/example/skills/contents/skills/guide/SKILL.md?ref=${commit}`,
  );
  for (const [, options] of request.mock.calls) {
    expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(options.headers.Authorization).toBeUndefined();
  }
});
it("denies arbitrary URLs, path traversal, branches and injected execution settings", async () => {
  for (const patch of [
    { repo: "https://evil.test/org" },
    { path: "../SKILL.md" },
    { path: "dir/%2f/SKILL.md" },
    { commit: "main" },
    { path: "SKILL.md?ref=main" },
    { token: "x" },
  ])
    expect(skillSource.safeParse({ ...source, ...patch }).success).toBe(false);
  for (const raw of [
    manifest.replace("guide", "wrong"),
    `${manifest}\u202e`,
    manifest.replace("description", "hooks: {}\ndescription"),
    `${manifest} !\x60command\x60`,
    manifest + "x".repeat(65536),
  ]) {
    vi.stubGlobal("fetch", async () => file(raw));
    await expect(inspectSkill({ ...source, commit })).rejects.toThrow();
  }
});

it("reviews local manifests offline and binds the normalized preview to its content hash", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const local = { repo: "local", path: "SKILL.md", content: manifest } as const;
  const preview = await inspectSkill(local);
  expect(preview.commit).toBe(preview.profile.version);
  expect(await inspectSkill({ ...local, content: preview.content })).toEqual(preview);
  for (const content of [
    `${manifest}\u202e`,
    `${manifest}\n-----BEGIN PRIVATE KEY-----`,
    `${manifest}\u0000`,
    manifest + "文".repeat(24000),
  ])
    await expect(inspectSkill({ ...local, content })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
