import { randomUUID } from "node:crypto";
import type { AgentEvent, Execution } from "@navi/protocol/internal";
import type { SteerInput, Step } from "@navi/protocol/public";
import { extractedTextLimit } from "@navi/protocol/public";
import { type DocumentPart, extract, LimitError } from "../attachments/extract.ts";
import { type ResolveHarness, resolveHarness } from "../harness/registry.ts";
import type { ModelObserver } from "../observability/tracing.ts";
import { SandboxFailure } from "../sandbox/failure.ts";

export function createRunner(resolve: ResolveHarness) {
  return async function* execute(
    input: Execution,
    controller: AbortController,
    observer?: ModelObserver,
    steering?: AsyncIterable<SteerInput>,
  ): AsyncGenerator<AgentEvent> {
    controller.signal.throwIfAborted();
    const harness = resolve(input);
    if (!harness) {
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
        if (size > extractedTextLimit) throw new LimitError();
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
    try {
      yield* harness({ controller, documents, observer, steering });
    } catch (error) {
      controller.signal.throwIfAborted();
      if (
        error instanceof SandboxFailure &&
        (error.reason === "environment" || error.reason === "environment_unknown")
      ) {
        yield { type: "error", reason: error.reason };
        return;
      }
      throw error;
    }
  };
}

export const execute = createRunner(resolveHarness);
