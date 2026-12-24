import { randomUUID } from "node:crypto";
import type { AgentEvent, Execution, Step } from "@navi/protocol";
import { claude } from "./claude.ts";
import { describe, loadProvider } from "./config.ts";
import { type DocumentPart, extract, LimitError } from "./extract.ts";
import { fake } from "./fake.ts";
import type { ModelObserver } from "./tracing.ts";

export async function* execute(
  input: Execution,
  controller: AbortController,
  observer?: ModelObserver,
): AsyncGenerator<AgentEvent> {
  const provider = input.target ? loadProvider() : null;
  if (input.target && describe(provider)?.ref !== input.target.ref) {
    yield { type: "error", reason: "unavailable" };
    return;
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
    yield* claude(input, controller, provider, documents, observer);
  } else yield* fake(input.text, controller.signal, documents);
}
