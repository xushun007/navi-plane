import { skillPreview, skillSource } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { chunks, github } from "../tools/github.ts";
import { maxPackageBytes, readArchive, reviewPackage, unpackFiles } from "./skill-package.ts";

async function read(url: string, signal: AbortSignal, accept: string, limit: number) {
  const body = await github(url, signal, accept);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunks(body)) {
    size += chunk.length;
    if (size > limit) throw new Error();
    parts.push(chunk);
  }
  return new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(parts));
}
export async function inspectSkill(source: z.infer<typeof skillSource>) {
  const parsed = skillSource.parse(source);
  if ("content" in parsed || "archive" in parsed) {
    const skill =
      "archive" in parsed
        ? await readArchive(parsed.archive)
        : reviewPackage(parsed.content, parsed.assets);
    return skillPreview.parse({
      repo: parsed.repo,
      path: parsed.path,
      commit: skill.profile.version,
      ...skill,
    });
  }
  const { repo, path, commit: pinned } = parsed;
  const base = `https://api.github.com/repos/${repo}`;
  const signal = AbortSignal.timeout(18000);
  const commit =
    pinned ?? (await read(`${base}/commits/HEAD`, signal, "application/vnd.github.sha", 64)).trim();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error();
  if (parsed.includeFiles) {
    const prefix = path.slice(0, -8);
    const tree = z
      .object({
        truncated: z.literal(false),
        tree: z.array(
          z.object({
            path: z.string(),
            mode: z.string(),
            sha: z.string().regex(/^[a-f0-9]{40}$/),
            size: z.int().nonnegative().optional(),
          }),
        ),
      })
      .parse(
        JSON.parse(
          await read(
            `${base}/git/trees/${commit}?recursive=1`,
            signal,
            "application/vnd.github+json",
            2 * 1024 * 1024,
          ),
        ),
      );
    const entries = tree.tree.filter((e) => e.path.startsWith(prefix) && e.mode !== "040000");
    if (
      entries.length > 33 ||
      entries.some(
        (e) => !["100644", "100755"].includes(e.mode) || e.size === undefined || e.size > 65536,
      ) ||
      entries.reduce((sum, e) => sum + (e.size ?? 0), 0) > maxPackageBytes
    )
      throw new Error();
    const files = [];
    for (let i = 0; i < entries.length; i += 4) {
      files.push(
        ...(await Promise.all(
          entries.slice(i, i + 4).map(async (e) => {
            const content = await read(
              `${base}/git/blobs/${e.sha}`,
              signal,
              "application/vnd.github.raw+json",
              65536,
            );
            if (Buffer.byteLength(content) !== e.size) throw new Error();
            return { path: e.path.slice(prefix.length), content };
          }),
        )),
      );
    }
    if (!files.some((f) => f.path === "SKILL.md")) throw new Error();
    return skillPreview.parse({
      repo,
      path,
      commit,
      includeFiles: true,
      ...unpackFiles(files, path.split("/").at(-2)),
    });
  }
  const response = await read(
    `${base}/contents/${path}?ref=${commit}`,
    signal,
    "application/vnd.github+json",
    128 * 1024,
  );
  const file = z
    .object({
      type: z.literal("file"),
      path: z.literal(path),
      encoding: z.literal("base64"),
      size: z.int().positive().max(65536),
      content: z.string(),
    })
    .parse(JSON.parse(response));
  const bytes = Buffer.from(file.content, "base64");
  if (bytes.length !== file.size) throw new Error();
  const skill = reviewPackage(
    new TextDecoder("utf8", { fatal: true }).decode(bytes),
    undefined,
    path.split("/").at(-2),
  );
  return skillPreview.parse({ repo, path, commit, ...skill });
}
export function registerSkillSource(app: FastifyInstance) {
  app.post("/skills/inspect", async (req, reply) => {
    const parsed = skillSource.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send();
    try {
      return await inspectSkill(parsed.data);
    } catch {
      return reply.code(422).send();
    }
  });
}
