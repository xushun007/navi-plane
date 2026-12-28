import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { SkillBinding } from "../../capabilities/skills.ts";
import { todoName } from "./plan.ts";

export function capabilityOptions(
  bindings: SkillBinding[],
  external: { names: string[]; search?: boolean },
) {
  const skills = bindings.map((skill) => skill.profile.name);
  function selectedSkill(input: unknown) {
    if (input && typeof input === "object" && "skill" in input)
      return skills.find((name) => name === input.skill);
  }
  function extension(name: string, input: unknown) {
    if (name === "Skill" && skills.length)
      return { tool: "skill" as const, name: selectedSkill(input) };
    if (external.search && name === "ToolSearch") return { tool: "search" as const };
    if (external.names.includes(name)) return { tool: "mcp" as const, name };
  }

  const options: Pick<Options, "tools" | "skills" | "hooks" | "settingSources"> = {
    // Only the isolated per-attempt config contains staged manifests. Ignore project settings.
    settingSources: skills.length ? ["user"] : [],
    tools: [
      todoName,
      ...(external.search ? ["ToolSearch"] : []),
      ...(skills.length ? ["Skill"] : []),
    ],
    ...(skills.length
      ? {
          skills,
          hooks: {
            PreToolUse: [
              {
                matcher: "Skill",
                hooks: [
                  async (event) => {
                    if (event.hook_event_name === "PreToolUse" && selectedSkill(event.tool_input))
                      return {};
                    return {
                      hookSpecificOutput: {
                        hookEventName: "PreToolUse",
                        permissionDecision: "deny",
                        permissionDecisionReason: "Skill unavailable for this Agent",
                      },
                    };
                  },
                ],
              },
            ],
          },
        }
      : {}),
  };
  return { options, extension };
}

export { skillInstructions } from "../../capabilities/instructions.ts";
