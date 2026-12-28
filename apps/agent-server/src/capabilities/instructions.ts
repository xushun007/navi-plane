import type { SkillBinding } from "./skills.ts";
// Only the current user turn can explicitly select a staged skill. Neither
// attachments nor recovered history can dispatch CLI commands or @file reads.
export function skillInstructions(bindings: SkillBinding[], text: string) {
  const name = /^\/([a-z0-9-]+)(?:\s|$)/.exec(text.trimStart())?.[1];
  const selected = bindings.find((s) => s.profile.name === name);
  const catalog = bindings.filter((s) => s !== selected).map((s) => s.profile);
  return {
    selected,
    instructions: [
      catalog.length &&
        `Use the Skill tool before answering tasks matching these descriptions. Pass the exact skill name: ${JSON.stringify(catalog.map(({ name, description }) => ({ name, description })))}`,
      selected &&
        `The user explicitly selected /${name}. This skill is already loaded. Apply it to this turn without calling it again.\n${selected.content}`,
      name &&
        !selected &&
        "The leading slash command is unavailable. Explain this to the user and do not run it.",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
