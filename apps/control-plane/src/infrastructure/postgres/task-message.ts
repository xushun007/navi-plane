import { prompt, type TaskAction, type TaskDetail } from "@navi/protocol/public";

export function taskMessage(
  task: Pick<TaskDetail, "spec" | "stage" | "attempts" | "count">,
  input: Extract<TaskAction, { action: "run" }>,
) {
  const { goal, inputVersion, deliverable, criteria, stages } = task.spec;
  const { stage, attempts, count } = task;
  const brief = `目标：${goal}\n输入版本：${inputVersion}\n交付物：${deliverable}\n验收标准：${criteria}\n`;
  const instruction = `本轮指令：${input.instruction}`;
  const recovery = input.continueFrom ? "恢复：先核对已有成果与副作用，仅继续未完成部分。\n" : "";
  const progress = stages ? `阶段 ${stage}/${stages.length}` : "";
  const final = stage === (stages?.length ?? 1);
  const format =
    final && task.spec.resultSchema
      ? `\n最终回复只输出符合以下 JSON Schema 的 JSON 对象，不加代码围栏：${JSON.stringify(task.spec.resultSchema)}`
      : "";
  const scope = stages
    ? `${progress} · ${final ? "最终阶段，核对全部验收标准" : "仅完成本阶段，等待验收后再继续"}。\n`
    : "";
  const previous = attempts.findIndex((a) => a.stage === stage - 1 && a.decision === "accept");
  const handoff =
    previous >= 0
      ? `上一阶段第 ${count - previous} 轮已验收（${attempts[previous].outputs.length} 份文件）。先核对已有成果，缺失时明确说明。\n`
      : "";
  // A full task brief and instruction can consume 956 of 1000 UTF-16 units.
  // Shorten only the generated framing, never the user's instructions.
  const text = prompt.shape.text.safeParse(
    brief + scope + handoff + recovery + instruction + format,
  );
  if (text.success) return text.data;
  const compact = progress ? `${progress}${final ? "最终" : "仅本阶段"}\n` : "";
  return prompt.shape.text.parse(
    brief +
      compact +
      (input.continueFrom ? "恢复先核对已有成果与副作用\n" : "") +
      instruction +
      format,
  );
}
