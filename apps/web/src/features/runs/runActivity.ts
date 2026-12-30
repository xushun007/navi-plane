import type { Run, Step } from "@navi/protocol/public";

export const toolLabels = {
  environment: "准备环境",
  extract: "解析附件",
  save: "生成文件",
  read: "读取项目",
  edit: "拟定修改",
  calculate: "计算",
  bash: "执行 Bash",
  review: "复盘执行记录",
  skill: "加载技能",
  resource: "读取技能资源",
  search: "搜索工具",
  mcp: "调用 MCP 工具",
} satisfies Record<Step["tool"], string>;

export function toolTitle({ tool, name, approval }: Step) {
  if (approval)
    return `${name} · ${{ pending: "等待确认", approved: "已允许一次", denied: "已拒绝", expired: "确认已过期" }[approval.status]}`;
  if (!name) return toolLabels[tool];
  return `${toolLabels[tool]} ${name}`;
}

export function runActivity(run: Run, disconnected: boolean) {
  if (disconnected) return "等待重新连接";
  const active = run.steps.filter((step) => step.status === "running");
  if (active.some((s) => s.approval?.status === "pending")) return "等待工具调用确认";
  if (active.length > 1) return `同时执行 ${active.length} 个步骤`;
  if (active[0]?.phase === "preparing") return "正在准备工具参数";
  if (active.length) {
    const step = active[0];
    return step.tool === "skill" || step.tool === "mcp" ? toolTitle(step) : toolLabels[step.tool];
  }
  if (run.context?.modelPhase === "compacting") return "正在压缩上下文";
  if (run.context?.modelPhase === "finalizing") return "正在完成本轮";
  if (run.thinking?.durationMs === null) return "思考中";
  if (run.answer) return "已收到正文";
  if (run.steps.length || run.thinking) return "等待后续响应";
  if (run.context?.modelPhase === "active") return "模型处理中";
  return run.runtimeId ? "等待响应" : "等待分配实例";
}
