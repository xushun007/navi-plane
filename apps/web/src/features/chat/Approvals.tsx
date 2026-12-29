import type { Run } from "@navi/protocol/public";
import { useState } from "react";
import { api } from "../../shared/api/api";
import "./approvals.css";

export function Approvals({ run, disconnected }: { run: Run; disconnected: boolean }) {
  const pending = run.steps.filter(
    (step) => step.status === "running" && step.approval?.status === "pending",
  );
  const step = pending[0];
  if (!step?.approval) return null;
  return (
    <section className="tool-confirm" aria-label="工具调用确认">
      <strong>
        允许调用 <code>{step.name}</code>？{pending.length > 1 && `（${pending.length} 项待确认）`}
      </strong>
      <p>
        参数名（值已隐藏）{step.approval.fields.join("、") || "无"} · 仅限本次调用，2
        分钟内未确认将跳过
      </p>
      <Decision key={step.id} id={step.id} runId={run.id} disconnected={disconnected} />
    </section>
  );
}
function Decision({
  id,
  runId,
  disconnected,
}: {
  id: string;
  runId: string;
  disconnected: boolean;
}) {
  const [status, setStatus] = useState("");
  async function submit(allow: boolean) {
    setStatus("提交中…");
    try {
      const result = await api.approve(runId, id, allow);
      setStatus(
        result === null
          ? "请求已处理或已失效"
          : `已记录「${result ? "允许一次" : "拒绝"}」，等待执行实例确认`,
      );
    } catch {
      setStatus("提交结果未知，请刷新核对");
    }
  }
  if (status || disconnected) return <span role="status">{status || "连接恢复后可确认"}</span>;
  return (
    <div>
      <button type="button" onClick={() => submit(false)}>
        拒绝
      </button>
      <button type="button" onClick={() => submit(true)}>
        允许一次
      </button>
    </div>
  );
}
