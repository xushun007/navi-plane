import type { AgentEvent, Execution } from "@navi/protocol/internal";
import { defaultHarness, externalHarness, type SteerInput } from "@navi/protocol/public";
import type { DocumentPart } from "../attachments/extract.ts";
import { codexHarness, loadRegistry } from "../bootstrap/config.ts";
import type { ModelObserver } from "../observability/tracing.ts";
import { claude } from "./claude/claude.ts";
import { codex } from "./codex/codex.ts";
import { external } from "./external/http.ts";
import { fake } from "./fake/fake.ts";

export interface HarnessContext {
  controller: AbortController;
  documents: DocumentPart[];
  observer?: ModelObserver;
  steering?: AsyncIterable<SteerInput>;
}

export type Harness = (context: HarnessContext) => AsyncGenerator<AgentEvent>;
export type ResolveHarness = (input: Execution) => Harness | undefined;

// Only the trusted server registry can select a real provider and credentials.
// Null explicitly selects the offline adapter. Never fall back on a binding error.
export const resolveHarness: ResolveHarness = (input) => {
  if (!input.target) {
    if (input.sandboxId) return;
    return ({ controller, documents }) => fake(input.text, controller.signal, documents);
  }
  const registry = loadRegistry();
  if (
    input.target.cloud?.storage === "agenticfs" &&
    (!input.storageScope || input.storageScope !== registry.storageScope)
  )
    return;
  if (input.target.harness === externalHarness) {
    const remote = registry.resolveExternal(input.target);
    if (
      !remote ||
      !input.externalTask ||
      input.sandboxId ||
      input.workspaceGit ||
      input.harnessState ||
      input.personalSkill
    )
      return;
    return ({ controller }) => external(input, remote, controller.signal);
  }
  const selected = registry.resolve(input.target);
  if (!selected) return;
  if (
    input.sandboxId &&
    (!selected.cloud || !input.sandboxScope || input.sandboxScope !== registry.sandboxScope)
  )
    return;
  const disabled = new Set(input.disabledSkills);
  const provider =
    selected.skills && disabled.size
      ? {
          ...selected,
          skills: selected.skills.filter((skill) => !disabled.has(skill.profile.version)),
        }
      : selected;
  if (input.target.harness === codexHarness) {
    if (input.personalSkill || input.harnessState) return;
    return (context) => codex(input, provider, context);
  }
  if ((input.target.harness ?? defaultHarness) !== defaultHarness) return;
  return ({ controller, documents, observer, steering }) =>
    claude(input, controller, provider, documents, observer, steering);
};
