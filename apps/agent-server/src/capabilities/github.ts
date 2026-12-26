import { skillPreview, skillSource } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { chunks, github } from "../tools/github.ts";
import { parseSkill } from "./skills.ts";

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
  if ("content" in parsed) {
    const skill = review(parseSkill(parsed.content));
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
  const skill = parseSkill(
    new TextDecoder("utf8", { fatal: true }).decode(bytes),
    path.split("/").at(-2),
  );
  return skillPreview.parse({ repo, path, commit, ...review(skill) });
}
function review(skill: ReturnType<typeof parseSkill>) {
  // Reject hidden direction changes in reviewed source and obvious private key material.
  if (
    /[\u202a-\u202e\u2066-\u2069]|-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(skill.content) ||
    Buffer.byteLength(skill.content) > 65536
  )
    throw new Error();
  return skill;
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
