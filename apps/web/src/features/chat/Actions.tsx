import { ActionBarPrimitive, useAuiState } from "@assistant-ui/react";
import { type Run, timingKeys, totalTokens } from "@navi/protocol/public";
import {
  ArrowRight,
  ChartNoAxesColumn,
  Check,
  Copy,
  Download,
  PencilLine,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { useId, useState } from "react";
import { timingLabels } from "../timings";
import "./actions.css";
import "./recovery.css";
export type Rate = (id: string, value: Run["feedback"]) => Promise<void>;
export function Actions({ run, rate }: { run: Run; rate: Rate }) {
  const copied = useAuiState((s) => s.message.isCopied);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [show, setShow] = useState(false);
  const usage = run.usage;
  async function vote(value: Run["feedback"]) {
    setPending(true);
    setFailed(false);
    try {
      await rate(run.id, value === run.feedback ? null : value);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <ActionBarPrimitive.Root className="actions">
        <ActionBarPrimitive.Copy
          aria-label={copied ? "已复制" : "复制回复"}
          title={copied ? "已复制" : "复制回复"}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </ActionBarPrimitive.Copy>
        {run.status === "SUCCEEDED" &&
          (["up", "down"] as const).map((value) => {
            const label = value === "up" ? "有帮助" : "没有帮助";
            const Icon = value === "up" ? ThumbsUp : ThumbsDown;
            return (
              <button
                type="button"
                key={value}
                title={label}
                aria-label={label}
                disabled={pending}
                aria-pressed={run.feedback === value}
                onClick={() => vote(value)}
              >
                <Icon size={15} />
              </button>
            );
          })}
        <ActionBarPrimitive.ExportMarkdown
          filename={`navi-${run.id}.md`}
          aria-label="导出 Markdown"
          title="导出 Markdown"
        >
          <Download size={16} />
        </ActionBarPrimitive.ExportMarkdown>
        {usage && (
          <button
            type="button"
            className="usage-toggle"
            aria-expanded={show}
            title="用量明细"
            onClick={() => setShow(!show)}
          >
            <ChartNoAxesColumn size={15} />
            {totalTokens(usage).toLocaleString()} tokens
          </button>
        )}
      </ActionBarPrimitive.Root>
      {failed && <small role="alert">反馈保存失败，请重试</small>}
      {usage && show && (
        <dl className="usage">
          <div>
            <dt>输入</dt>
            <dd>{usage.input}</dd>
          </div>
          <div>
            <dt>输出</dt>
            <dd>{usage.output}</dd>
          </div>
          {run.context?.reasoningOutputTokens !== undefined && (
            <div>
              <dt>其中推理</dt>
              <dd>{run.context.reasoningOutputTokens}</dd>
            </div>
          )}
          <div>
            <dt>缓存读取</dt>
            <dd>{usage.read}</dd>
          </div>
          <div>
            <dt>缓存写入</dt>
            <dd>{usage.write}</dd>
          </div>
          {run.finished && run.finished > run.started && (
            <div>
              <dt>全程平均输出</dt>
              <dd>{((usage.output * 1000) / (run.finished - run.started)).toFixed(1)} t/s</dd>
            </div>
          )}
          <div>
            <dt>预估费用</dt>
            <dd>
              {usage.cost ? `${usage.cost.currency} ${usage.cost.amount.toFixed(6)}` : "未配置单价"}
            </dd>
          </div>
          {timingKeys.map((key) => {
            const ms = run.context?.[key];
            return ms === undefined ? null : (
              <div key={key}>
                <dt>{timingLabels[key]}</dt>
                <dd>{ms.toLocaleString()} ms</dd>
              </div>
            );
          })}
        </dl>
      )}
    </>
  );
}

export function Recovery({ run, onRecover }: { run: Run; onRecover: () => void }) {
  const hint = useId();
  const busy = useAuiState((s) => s.thread.isRunning || s.thread.isDisabled);
  const hasDraft = useAuiState((s) =>
    Boolean(s.thread.composer.text || s.thread.composer.attachments.length),
  );
  const interrupted = run.status === "INTERRUPTED";
  const hasFiles = run.files.some((file) => file.kind === "input");
  const Icon = interrupted ? ArrowRight : PencilLine;
  return (
    <div className="recovery">
      <button type="button" onClick={onRecover} disabled={busy || hasDraft} aria-describedby={hint}>
        <Icon size={15} />
        {interrupted ? "继续" : "重新编辑"}
      </button>
      <span id={hint}>
        {hasDraft
          ? "输入框中已有草稿，请先处理草稿。"
          : interrupted
            ? "请先核对已执行的操作。点击将发送新消息“继续”。"
            : "仅填回原文，确认后再发送。"}
        {hasFiles && "原附件需重新选择，可点击附件旁的“再次引用”。"}
        {run.steps.some((step) => step.tool === "save" && step.status === "success") &&
          !run.files.some((file) => file.kind === "output") &&
          "暂存的文件未发布。"}
        {run.steps.some((step) => step.tool === "bash") &&
          "续作前请先检查 /work 中的文件，避免重复执行命令。"}
      </span>
    </div>
  );
}
