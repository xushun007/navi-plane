import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { skillProfile } from "@navi/protocol/public";
import { parse } from "yaml";
import { z } from "zod";

const metadata = skillProfile
  .pick({ name: true, description: true })
  .extend({
    license: z.string().optional(),
    compatibility: z.string().optional(),
    metadata: z.record(z.string(), z.string()).optional(),
  })
  .strict();
const bundled = fileURLToPath(new URL("../../../../skills/", import.meta.url));
export type SkillBinding = { profile: z.infer<typeof skillProfile>; content: string };

function readSkill(root: string, name: string): SkillBinding {
  const directory = join(root, skillProfile.shape.name.parse(name));
  if (!lstatSync(directory).isDirectory()) throw new Error();
  const fd = openSync(
    join(directory, "SKILL.md"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536) throw new Error();
    return parseSkill(readFileSync(fd, "utf8"), name);
  } finally {
    closeSync(fd);
  }
}

export function parseSkill(source: string, name?: string): SkillBinding {
  if (Buffer.byteLength(source) > 65536) throw new Error();
  const raw = source.replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(raw);
  if (!match || /!\s*\x60|\x60{3}!|\$|\0/.test(raw)) throw new Error();
  const data = metadata.parse(
    parse(match[1], { schema: "failsafe", maxAliasCount: 0, logLevel: "error" }),
  );
  if ((name && data.name !== name) || !match[2]?.trim() || /[\r\n]/.test(data.description))
    throw new Error();
  name = data.name;
  // Rebuild a static manifest. Never stage execution settings, sibling files or scripts.
  const content = `---\nname: ${name}\ndescription: ${JSON.stringify(data.description)}\n---\n${match[2]}`;
  const version = createHash("sha256").update(content).digest("hex");
  return { profile: { name, description: data.description, version }, content };
}

export function skillLoader(path?: string) {
  const root = resolve(path?.trim() || bundled);
  const loaded = new Map<string, SkillBinding>();
  return (name: string) => {
    try {
      const binding = loaded.get(name) ?? readSkill(root, name);
      loaded.set(name, binding);
      return binding;
    } catch {
      throw new Error("Invalid or unavailable Agent Skill");
    }
  };
}

export async function stageSkills(config: string, skills: SkillBinding[]) {
  for (const { profile, content } of skills) {
    const directory = join(config, "skills", profile.name);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "SKILL.md"), content, { flag: "wx", mode: 0o600 });
  }
}
