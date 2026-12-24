import { MessagePrimitive } from "@assistant-ui/react";
import type { Run } from "@navi/protocol";
import { CheckCircle2, FileCode2, LoaderCircle } from "lucide-react";
import { memo } from "react";
import { Actions, type Rate, Recovery } from "./Actions";
import { Files, Steps } from "./Files";
import { Markdown } from "./Markdown";
import { Plane } from "./Plane";
import { Reasoning, RunContext } from "./Reasoning";
import { labels } from "./useChat";

export const Message = memo(function Message({
  run,
  userRun,
  rate,
  onRecover,
}: {
  run?: Run;
  userRun?: Run;
  rate: Rate;
  onRecover?: () => void;
}) {
  if (!run)
    return (
      <MessagePrimitive.Root className="user">
        {userRun?.artifact && (
          <a
            className="artifact-link"
            href={`/v1/sessions/${userRun.sessionId}/files/${userRun.artifact.baseId}`}
            download
          >
            <FileCode2 size={15} /> 下载本轮引用的 HTML 版本
          </a>
        )}
        {userRun && <Files run={userRun} kind="input" />}
        <div className="content">
          <MessagePrimitive.Parts />
        </div>
      </MessagePrimitive.Root>
    );
  return (
    <MessagePrimitive.Root className="assistant">
      <div className="byline">
        <Plane />
        <strong>Navi</strong>
        {run.status === "RUNNING" && !run.answer && !run.thinking && (
          <span className="phase">
            <LoaderCircle size={14} className="spin" />
            等待响应
          </span>
        )}
      </div>
      <Steps run={run} />
      <RunContext.Provider value={run}>
        <div className="content">
          <MessagePrimitive.Parts components={{ Text: Markdown, Reasoning }} />
        </div>
      </RunContext.Provider>
      <Files run={run} kind="output" />
      <div className="message-actions">
        <small className={run.status} aria-live="polite">
          {run.status === "SUCCEEDED" && <CheckCircle2 size={13} />}
          {run.status === "RUNNING" && run.answer ? "正在生成" : labels[run.status]}
          {run.finished !== null && ` · ${((run.finished - run.started) / 1000).toFixed(2)} s`}
        </small>
        {run.answer && run.status !== "RUNNING" && <Actions run={run} rate={rate} />}
      </div>
      {onRecover && run.status !== "RUNNING" && run.status !== "SUCCEEDED" && (
        <Recovery run={run} onRecover={onRecover} />
      )}
    </MessagePrimitive.Root>
  );
});
