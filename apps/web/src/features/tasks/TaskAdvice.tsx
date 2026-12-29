import {
  type AgentTarget,
  canAdvise,
  readAdvice,
  reviewLogs,
  type TaskAction,
  type TaskDetail,
} from "@navi/protocol/public";
import { useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

type Advice = TaskDetail["advice"][number];
type Submit = (input: TaskAction) => Promise<void>;

export function AdviceRequest({
  item,
  busy,
  act,
}: {
  item: TaskDetail;
  busy: boolean;
  act: Submit;
}) {
  const [agents, set] = useState<AgentTarget[]>();
  const [outputIds, pick] = useState<string[]>([]);
  const [includeLogs, shareLogs] = useState(false);
  const [logs, setLogs] = useState<ReturnType<typeof reviewLogs> | null>();
  const [ref, choose] = useState("");
  const [failed, fail] = useState(false);
  const [open, show] = useState(false);
  const review = item.status === "REVIEW";
  useEffect(() => {
    if (!open) return;
    let active = true;
    fail(false);
    api
      .capabilities()
      .then((data) => {
        if (active) set((data.agents ?? []).filter(canAdvise));
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [open]);
  const runId = item.attempts[0]?.id;
  useEffect(() => {
    if (!open || !review || !ref || !runId) return;
    const controller = new AbortController();
    api
      .execution(runId, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      .then((run) => {
        if (run.id !== runId) throw Error();
        if (!controller.signal.aborted) setLogs(reviewLogs(run.steps));
      })
      .catch(() => {
        if (!controller.signal.aborted) setLogs(null);
      });
    return () => controller.abort();
  }, [open, review, ref, runId]);
  if (
    !review &&
    item.spec.maxRuns !== undefined &&
    item.spec.maxRuns - item.count - item.advice.length === 1
  )
    return <small>仅剩一次执行额度，已留给任务执行。</small>;
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{review ? "独立评审" : "模型规划"}</summary>
      <div className="business-form">
        <small>
          在新会话中发送任务说明、阶段、最近一轮指令与答复、验收意见、工具状态和输出文件元数据。占用一次执行额度，可能产生费用。建议需人工确认。
        </small>
        {failed ? (
          <span role="alert">无法加载 Agent，请刷新任务。</span>
        ) : !agents ? (
          <small>正在读取 Agent…</small>
        ) : !agents.length ? (
          <small>需要在 NAVI_AGENTS 注册无工具、技能和 MCP 的 Claude Agent。</small>
        ) : (
          <>
            <label>
              选择顾问
              <select
                value={ref}
                disabled={busy}
                onChange={(e) => {
                  choose(e.target.value);
                  pick([]);
                  shareLogs(false);
                }}
              >
                <option value="">请选择 Agent</option>
                {agents.map((a) => (
                  <option key={a.ref} value={a.ref}>
                    {a.agent.name} · {a.model} · {a.ref.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            {review && ref && (
              <small>
                自动附带平台记录的步骤状态、退出码及测试与构建结果。
                {logs === null ? "无法加载日志预览。" : ""}
              </small>
            )}
            {review && ref && logs && logs.entries.length > 0 && (
              <fieldset className="review-files">
                <legend>执行日志</legend>
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={includeLogs}
                    onChange={(e) => shareLogs(e.target.checked)}
                  />
                  附带最近 {logs.entries.length} 条 Bash 日志
                </label>
                <small>
                  命令和输出摘录会保存在顾问会话中。请先检查敏感信息。
                  {logs.omitted > 0 && `已省略较早的 ${logs.omitted} 条。`}
                </small>
                <details>
                  <summary>预览发送内容</summary>
                  {logs.entries.map((log) => (
                    <pre
                      style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                      key={log.stepId}
                    >
                      {[log.command, log.stdout, log.stderr].join("\n")}
                    </pre>
                  ))}
                </details>
              </fieldset>
            )}
            {review && ref && item.outputs.length > 0 && (
              <fieldset className="review-files">
                <legend>附带本轮产物正文（可选）</legend>
                <small>
                  勾选的全文将发送给所选模型，保存在顾问会话中。请先检查敏感信息。取消勾选只发送文件元数据。
                </small>
                {item.outputs.map((file) => (
                  <label key={file.id}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={outputIds.includes(file.id)}
                      onChange={(e) =>
                        pick(
                          e.target.checked
                            ? [...outputIds, file.id]
                            : outputIds.filter((id) => id !== file.id),
                        )
                      }
                    />
                    {file.name} · {file.bytes} 字节 · {file.sha256.slice(0, 12)}
                  </label>
                ))}
              </fieldset>
            )}
            <Button
              disabled={busy || !ref}
              onClick={() =>
                void act({
                  action: "advise",
                  revision: item.revision,
                  purpose: review ? "assess" : "plan",
                  ref,
                  includeLogs: review && includeLogs && logs?.entries.length ? true : undefined,
                  outputIds: review && outputIds.length ? outputIds : undefined,
                })
              }
            >
              {review
                ? outputIds.length
                  ? `发送 ${outputIds.length} 份正文并评审`
                  : "评审本轮交付"
                : "生成剩余计划"}
            </Button>
          </>
        )}
      </div>
    </details>
  );
}

export function AdviceRecord({ row, select }: { row: Advice; select: (id: string) => void }) {
  const result = readAdvice(row.purpose, row.answer);
  return (
    <article>
      <strong>
        {row.purpose === "plan" ? "规划" : "独立评审"} · {row.advisor}
      </strong>
      {row.includedLogs && <div>已附带 Bash 日志摘录</div>}
      {row.evidence.map((file) => (
        <div key={file.id}>
          评审附件 · {file.name} · SHA-256 {file.sha256}
        </div>
      ))}
      {row.subject && <div>依据执行 · {row.subject}</div>}
      {row.status !== "SUCCEEDED" ? (
        <p>
          {
            { RUNNING: "处理中", FAILED: "请求失败", INTERRUPTED: "请求中断", CANCELLED: "已取消" }[
              row.status
            ]
          }
        </p>
      ) : !result ? (
        <p role="alert">回复格式不符合要求，未应用。请打开顾问会话核对。</p>
      ) : "stages" in result ? (
        <div>建议步骤 · {result.stages.join(" → ")}</div>
      ) : (
        <>
          <p>
            建议 · {{ pass: "通过", revise: "修改", insufficient: "证据不足" }[result.verdict]} ·
            模型评分 {result.score}/100
          </p>
          <p>依据 · {result.evidence}</p>
          <p>缺口与建议 · {result.gaps}</p>
          <small>
            {row.evidence.length
              ? "评审材料含所选正文，未独立运行测试。"
              : "评审材料仅含执行记录及文件元数据，未附产物正文。"}
          </small>
        </>
      )}
      {row.applied && <p>已采用的完整计划 · {row.applied.join(" → ")}</p>}
      <Button variant="ghost" onClick={() => select(row.sessionId)}>
        打开顾问会话
      </Button>
    </article>
  );
}

export function EditSuggestion({
  item,
  busy,
  act,
}: {
  item: TaskDetail;
  busy: boolean;
  act: Submit;
}) {
  const [draft, edit] = useState<string>();
  const row = item.advice[0];
  if (!row || row.revision !== item.revision || row.purpose !== "plan") return null;
  const result = readAdvice(row.purpose, row.answer);
  if (!result || !("stages" in result)) return null;
  const value = draft ?? result.stages.join("\n");
  const stages = value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const exceeds =
    item.spec.maxRuns !== undefined &&
    stages.length > item.spec.maxRuns - item.count - item.advice.length;
  return (
    <div className="business-form">
      <label>
        调整剩余步骤（每行一项，最多 160 字）
        <textarea rows={5} value={value} disabled={busy} onChange={(e) => edit(e.target.value)} />
      </label>
      <small>
        替换第 {item.stage} 阶段及后续指令，保留已完成阶段和最终验收规则。采用后需手动启动。
      </small>
      {exceeds && <span role="alert">步骤数超过剩余执行次数。</span>}
      <Button
        disabled={busy || !stages.length || exceeds || stages.some((s) => s.length > 160)}
        onClick={() =>
          void act({ action: "adopt", revision: item.revision, runId: row.id, stages })
        }
      >
        确认采用计划
      </Button>
    </div>
  );
}
