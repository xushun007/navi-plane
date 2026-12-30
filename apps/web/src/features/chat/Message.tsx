import { MessagePrimitive } from "@assistant-ui/react";
import type { Run } from "@navi/protocol/public";
import { CheckCircle2, FileCode2 } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { Contributions } from "../../shared/ui/Contributions";
import { Markdown } from "../../shared/ui/Markdown";
import { Plane } from "../../shared/ui/Plane";
import { Files } from "../attachments/Files";
import { Execution } from "../runs/Execution";
import { Reasoning, RunContext } from "../runs/Reasoning";
import { ModelProgress, RunProgress } from "../runs/RunProgress";
import { TaskPlan } from "../runs/TaskPlan";
import { Actions, type Rate, Recovery } from "./Actions";
import { timelineRenderers } from "./contributions";
import { SteeringHistory } from "./Steering";
import { labels } from "./useChat";

export const Message = memo(function Message({
  run,
  delivery,
  userRun,
  disconnected,
  rate,
  onRecover,
}: {
  run?: Run;
  delivery?: { runId: string };
  userRun?: Run;
  disconnected: boolean;
  rate: Rate;
  onRecover?: () => void;
}) {
  const byline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!delivery || !run?.id) return;
    const frame = requestAnimationFrame(() => byline.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [delivery, run?.id]);
  if (!run)
    return (
      <MessagePrimitive.Root className="user">
        {userRun?.origin && (
          <small className="event-origin">
            HTTP 事件 · {userRun.origin.source} · {userRun.origin.eventId}
          </small>
        )}
        {userRun?.artifact?.projectVersion ? (
          <span className="artifact-link">
            <FileCode2 size={15} /> 本轮引用项目 · v{userRun.artifact.projectVersion}
          </span>
        ) : (
          userRun?.artifact && (
            <a
              className="artifact-link"
              href={`/v1/sessions/${userRun.sessionId}/files/${userRun.artifact.baseId}`}
              download
            >
              <FileCode2 size={15} /> 下载本轮引用的 HTML 版本
            </a>
          )
        )}
        {userRun && <Files run={userRun} kind="input" />}
        <div className="content">
          <MessagePrimitive.Parts />
        </div>
      </MessagePrimitive.Root>
    );
  return (
    <MessagePrimitive.Root className="assistant" data-disconnected={disconnected || undefined}>
      <div className="byline" ref={byline}>
        <Plane />
        <strong>Navi</strong>
        {delivery && <small>最终交付</small>}
        {disconnected && <small>上次连接时的记录</small>}
      </div>
      {run.plan.length > 0 && (
        <TaskPlan items={run.plan} status={run.status} disconnected={disconnected} />
      )}
      <Execution run={run} disconnected={disconnected} />
      <RunContext.Provider value={run}>
        <div className="content">
          {run.thinking && !run.thinking.text && <Reasoning text="" />}
          <MessagePrimitive.Parts components={{ Text: Markdown, Reasoning }} />
        </div>
      </RunContext.Provider>
      {run.steering.length > 0 && <SteeringHistory run={run} />}
      <Files run={run} kind="output" />
      <Contributions
        key={run.id}
        items={timelineRenderers}
        context={{
          id: run.id,
          sessionId: run.sessionId,
          status: run.status,
          workChanges: run.workChanges,
        }}
      />
      <div className="message-actions">
        {run.status === "RUNNING" ? (
          <RunProgress run={run} disconnected={disconnected} />
        ) : (
          <small className={run.status} aria-live="polite">
            {run.status === "SUCCEEDED" && <CheckCircle2 size={13} />}
            {labels[run.status]}
            {run.finished !== null && ` · ${((run.finished - run.started) / 1000).toFixed(2)} s`}
            {run.context?.firstOutputMs != null && (
              <span title="从分配执行实例到收到首段正文，包含工具执行和用户确认等待时间">
                {" "}
                · 首段正文 {(run.context.firstOutputMs / 1000).toFixed(1)} 秒
              </span>
            )}
            {run.steps.length > 0 && <span> · {run.steps.length} 个执行步骤</span>}
            {!run.usage && <ModelProgress run={run} />}
          </small>
        )}
        {run.answer && run.status !== "RUNNING" && <Actions run={run} rate={rate} />}
      </div>
      {onRecover && run.status !== "RUNNING" && run.status !== "SUCCEEDED" && (
        <Recovery run={run} onRecover={onRecover} />
      )}
    </MessagePrimitive.Root>
  );
});
