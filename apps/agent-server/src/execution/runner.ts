import { randomUUID } from "node:crypto";
import type { AgentEvent, Execution } from "@navi/protocol/internal";
import type { SteerInput, Step } from "@navi/protocol/public";
import { type DocumentPart, extract, LimitError } from "../attachments/extract.ts";
import { loadRegistry } from "../bootstrap/config.ts";
import { claude } from "../harness/claude/claude.ts";
import { fake } from "../harness/fake/fake.ts";
import type { ModelObserver } from "../observability/tracing.ts";

export async function* execute(
  input: Execution,
  controller: AbortController,
  observer?: ModelObserver,
  steering?: AsyncIterable<SteerInput>,
): AsyncGenerator<AgentEvent> {
  const provider = input.target ? loadRegistry().resolve(input.target) : null;
  if (input.target && !provider) {
    yield { type: "error", reason: "unavailable" };
    return;
  }
  if (provider?.skills && input.disabledSkills?.length) {
    provider.skills = provider.skills.filter(
      (skill) => !input.disabledSkills?.includes(skill.profile.version),
    );
  }
  const documents: DocumentPart[] = [];
  let size = 0;
  for (const file of input.files ?? []) {
    controller.signal.throwIfAborted();
    const step: Step = { id: randomUUID(), tool: "extract", status: "running", name: file.name };
    yield { type: "step", step };
    try {
      const doc = await extract(file);
      size += doc.text.length;
      if (size > 60000) throw new LimitError();
      documents.push(doc);
      yield {
        type: "step",
        step: { ...step, status: "success", characters: doc.image ? undefined : doc.text.length },
      };
    } catch (error) {
      yield { type: "step", step: { ...step, status: "failed" } };
      yield { type: "error", reason: error instanceof LimitError ? "limit" : "parse" };
      return;
    }
  }
  controller.signal.throwIfAborted();
  if (provider) {
    yield* claude(input, controller, provider, documents, observer, steering);
  } else yield* fake(input.text, controller.signal, documents);
}
