import { type Run, totalTokens } from "@navi/protocol/public";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { runActivity } from "./runActivity";
import "./run-progress.css";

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
      <span title="本轮已报告的用量，含缓存读写">
        {progress.calls ? `已统计 ${progress.calls} 次模型请求 · ` : "本轮累计 "}
        {totalTokens(progress).toLocaleString()} tokens
      </span>
      {!!progress.limitHits && <span>已触及单次输出上限 {progress.limitHits} 次</span>}
    </>
  );
}
