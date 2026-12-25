import { plan } from "@navi/protocol/public";
import { z } from "zod";
import { displayText } from "../../tools/display-text.ts";

export const todoName = "TodoWrite";
export const todoPrompt =
  "For complex multi-step work, use TodoWrite to publish a short plan before starting. Skip it for simple requests. Use concise public task titles in the user's language, without secrets or private reasoning. Update the full list as work changes, with one current task and only verified work marked completed. Never mark blocked or unfinished tasks completed.";

// Only confirmed replacements from the SDK can update this run's public plan.
// Never expose the raw input, activeForm, oldTodos or tool response text.
const result = z.object({
  newTodos: z
    .array(
      z
        .object({ content: z.string(), status: plan.element.shape.status })
        .transform(({ content, status }) => ({
          title: displayText(content.replace(/\s+/gu, " "), 220),
          status,
        })),
    )
    .pipe(plan),
});

export function taskPlan() {
  const pending = new Set<string>();
  return {
    start(id: string) {
      pending.add(id);
    },
    finish(id: string, failed: boolean | undefined, output: unknown) {
      if (!pending.delete(id) || failed) return;
      return result.safeParse(output).data?.newTodos;
    },
  };
}
