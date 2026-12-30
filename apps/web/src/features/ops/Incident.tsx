import type { Dashboard } from "@navi/protocol/public";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useState } from "react";
import { sessionPath } from "../../shared/sessionPath";
import "./incident.css";

const reasons = {
  timeout: "执行超时",
  runtime: "实例不可用",
  workspace: "工作区异常",
  model: "模型请求异常",
  other: "未分类",
};
const states = {
  empty: "未分配",
  running: "运行中",
  paused: "已暂停",
  released: "已释放",
  unknown: "待核实",
};

export function Incident({
  incident: r,
  elapsed,
  finished,
}: {
  incident: Dashboard["incidents"][number];
  elapsed: string;
  finished: string;
}) {
  const [open, toggle] = useState(false);
  const info = `incident-${r.id}`;
  const binding = r.sessionSandbox;
  return (
    <article className="incident">
      <div className="incident-head">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={info}
          onClick={() => toggle(!open)}
        >
          <span className="warn">{r.status === "FAILED" ? "失败" : "中断"}</span>
          <code>{r.id.slice(0, 8)}</code>
          <span>{reasons[r.reason]}</span>
          <span>{elapsed}</span>
          <time dateTime={new Date(r.finished).toISOString()}>{finished}</time>
          <span>
            诊断 <ChevronRight size={14} />
          </span>
        </button>
        <a href={sessionPath(r.sessionId)} className="open-session">
          打开会话 <ArrowUpRight size={14} />
        </a>
      </div>
      <div id={info} hidden={!open} className="incident-body">
        <dl>
          <dt>Run</dt>
          <dd>{r.id}</dd>
          <dt>Session</dt>
          <dd>{r.sessionId}</dd>
          <dt>派发节点</dt>
          <dd>{r.runtimeId ?? "无派发记录"}</dd>
          <dt>本轮最后上报的沙箱</dt>
          <dd>{r.observedSandboxId ?? "未记录"}</dd>
          <dt>会话最新沙箱记录</dt>
          <dd>{binding ? `${binding.id} · ${states[binding.state]}` : "未记录"}</dd>
          <dt>Trace</dt>
          <dd>
            {r.traceId ? (
              <>
                {r.traceId}
                <a
                  href={`/v1/runs/${r.id}/trace`}
                  referrerPolicy="no-referrer"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看追踪 <ArrowUpRight size={13} />
                </a>
              </>
            ) : (
              "未记录"
            )}
          </dd>
        </dl>
        {r.status === "INTERRUPTED" && <p>执行结果未确认，请先在会话中核对已完成的操作。</p>}
        {r.traceId && <p>追踪 ID 由本地记录，远端数据可能尚不可用。</p>}
      </div>
    </article>
  );
}
