import type { timingKeys } from "@navi/protocol/public";

export const timingLabels: Record<(typeof timingKeys)[number], string> = {
  queueMs: "排队",
  historyReadMs: "历史读取",
  workspacePrepareMs: "工作区准备",
  contextRestoreMs: "上下文恢复",
  harnessInitMs: "执行器初始化",
  modelFirstEventMs: "首次模型事件",
  llmTtftMs: "SDK 首 Token",
  firstOutputMs: "派发至首段正文",
};
