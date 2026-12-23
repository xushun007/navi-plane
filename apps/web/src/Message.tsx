import { ActionBarPrimitive, MessagePrimitive, useAuiState } from "@assistant-ui/react";
import type { Run } from "@navi/protocol";
import { Check, CheckCircle2, Copy, LoaderCircle } from "lucide-react";
import { memo } from "react";
import { Markdown } from "./Markdown";
import { Plane } from "./Plane";
import { Reasoning, RunContext } from "./Reasoning";
import { labels } from "./useChat";

function CopyAnswer() {
  const copied = useAuiState((s) => s.message.isCopied);
  return (
    <ActionBarPrimitive.Root>
      <ActionBarPrimitive.Copy
        aria-label={copied ? "已复制" : "复制回复"}
        title={copied ? "已复制" : "复制回复"}
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
}

export const Message = memo(function Message({ run }: { run?: Run }) {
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
        {run.answer && run.status !== "RUNNING" && <CopyAnswer />}
      </div>
    </MessagePrimitive.Root>
  );
});
