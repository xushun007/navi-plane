import { type Run, totalTokens } from "@navi/protocol/public";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import "./run-progress.css";

export const toolLabels = {
  extract: "解析附件",
  save: "生成文件",
  read: "读取项目",
  edit: "拟定修改",
  calculate: "计算",
  bash: "执行 Bash",
  review: "复盘执行记录",
};

export function runActivity(run: Run, disconnected: boolean) {
  if (disconnected) return "等待重新连接";
  const active = run.steps.filter((step) => step.status === "running");
  if (active.length > 1) return `同时执行 ${active.length} 个步骤`;
  if (active[0]?.phase === "preparing") return "正在准备工具参数";
  if (active.length) return toolLabels[active[0].tool];
  if (run.thinking?.durationMs === null) return "思考中";
  if (run.answer) return "已收到正文";
  if (run.steps.length || run.thinking) return "等待后续响应";
  return run.runtimeId ? "等待响应" : "等待分配实例";
}

// Wall time includes queueing. This timer never advances the execution phase.
export function Elapsed({ started, compact }: { started: number; compact?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.floor(Math.max(0, now - started) / 1000);
  const minutes = Math.floor(seconds / 60);
  if (compact)
    return (
      <span aria-live="off">
        {minutes > 0 && `${minutes} 分 `}
        {seconds % 60} 秒
      </span>
    );
  return (
    <span role="timer" aria-live="off" title="自提交起的总耗时，包含排队时间">
      已用 {minutes > 0 && `${minutes} 分 `}
      {seconds % 60} 秒
    </span>
  );
}

export function RunProgress({ run, disconnected }: { run: Run; disconnected: boolean }) {
  const finished = run.steps.filter((step) => step.status !== "running");
  const staged = finished.filter(
    (step) => step.tool === "save" && step.status === "success",
  ).length;
  const failed = finished.filter((step) => step.status === "failed").length;
  return (
    <small className={`run-progress ${run.status}`}>
      <span role="status">
        {!disconnected && <LoaderCircle size={13} className="spin" />}
        {runActivity(run, disconnected)}
      </span>
      {!disconnected && <Elapsed started={run.started} />}
      <ModelProgress run={run} />
      {finished.length > 0 && (
        <span>
          已结束 {finished.length} 步{failed > 0 && `，其中 ${failed} 步失败`}
        </span>
      )}
      {staged > 0 && (
        <span>
          暂存成功 {staged} 次{disconnected ? "，发布状态未知" : "，待发布"}
        </span>
      )}
      {!run.answer && run.thinking && !disconnected && <span>尚未收到正文</span>}
    </small>
  );
}

export function ModelProgress({ run }: { run: Run }) {
  const progress = run.context?.modelProgress;
  if (!progress) return null;
  return (
    <>
      <span title="仅统计已结束且返回用量的模型请求，含缓存读写">
        已统计 {progress.calls} 次模型请求 · {totalTokens(progress).toLocaleString()} tokens
      </span>
      {progress.limitHits > 0 && <span>已触及单次输出上限 {progress.limitHits} 次</span>}
    </>
  );
}
