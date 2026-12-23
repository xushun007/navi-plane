import { MessagePrimitive } from "@assistant-ui/react";
import type { Run } from "@navi/protocol";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { memo } from "react";
import { Actions, type Rate } from "./Actions";
import { Markdown } from "./Markdown";
import { Plane } from "./Plane";
import { Reasoning, RunContext } from "./Reasoning";
import { labels } from "./useChat";

export const Message = memo(function Message({ run, rate }: { run?: Run; rate: Rate }) {
  if (!run)
    return (
      <MessagePrimitive.Root className="user">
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
      <RunContext.Provider value={run}>
        <div className="content">
          <MessagePrimitive.Parts components={{ Text: Markdown, Reasoning }} />
        </div>
      </RunContext.Provider>
      <div className="message-actions">
        <small className={run.status} aria-live="polite">
          {run.status === "SUCCEEDED" && <CheckCircle2 size={13} />}
          {run.status === "RUNNING" && run.answer ? "正在生成" : labels[run.status]}
          {run.finished !== null && ` · ${((run.finished - run.started) / 1000).toFixed(2)} s`}
        </small>
        {run.answer && run.status !== "RUNNING" && <Actions run={run} rate={rate} />}
      </div>
    </MessagePrimitive.Root>
  );
});
