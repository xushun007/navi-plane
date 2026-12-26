import { useAui, useAuiState } from "@assistant-ui/react";
import type { Option } from "./targets";

export function SkillSuggestions({ target, focus }: { target: Option; focus: () => void }) {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const skills = (target.agent ?? target.extensions)?.skills;
  if (!skills?.length || !/^\/[a-z0-9-]*$/.test(text)) return null;
  const matches = skills.filter((s) => s.name.startsWith(text.slice(1)));
  return (
    <fieldset className="skill-suggestions" aria-label="可用技能">
      {matches.length ? (
        matches.map((skill) => (
          <button
            type="button"
            key={skill.name}
            onClick={() => {
              aui.thread.composer().setText(`/${skill.name} `);
              focus();
            }}
          >
            <strong>/{skill.name}</strong>
            <span>{skill.description}</span>
          </button>
        ))
      ) : (
        <span>当前会话没有匹配的技能</span>
      )}
    </fieldset>
  );
}
