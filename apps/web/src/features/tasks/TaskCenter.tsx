import type { ExecutionScope, ExecutionSummary, Run, Session, Target } from "@navi/protocol/public";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { Elapsed } from "../runs/RunProgress";
import { RunVerification } from "../verification/RunVerification";
import { TaskBoard } from "./TaskBoard";
import "./tasks.css";

const scopes = { all: "全部", active: "进行中", history: "已结束" };
const labels = { SUCCEEDED: "已完成", FAILED: "失败", CANCELLED: "已取消", INTERRUPTED: "已中断" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

function Detail({ execution }: { execution: ExecutionSummary }) {
  const [item, set] = useState<Run>();
  const [error, fail] = useState(false);
  const { id, sessionId, status } = execution;
  useEffect(() => {
    const controller = new AbortController();
    api
      .execution(id, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      .then((run) => {
        if (run.id !== id || run.sessionId !== sessionId) throw new Error();
        if (!controller.signal.aborted) set(run);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [id, sessionId]);
  if (error) return <span role="alert">读取详情失败，请收起后重试。</span>;
  if (!item) return <span role="status">读取详情中…</span>;
  return (
    <div className="task-detail">
      <div>{item.text}</div>
      {item.answer && (
        <p>
          {item.answer.slice(0, 2000)}
          {item.answer.length > 2000 ? "…（打开会话查看全文）" : ""}
        </p>
      )}
      {status === "RUNNING" ? (
        <small>当前为展开时的快照。打开会话查看实时进度及审批。</small>
      ) : (
        <RunVerification run={item} />
      )}
    </div>
  );
}

type Select = (id: string, runId?: string) => void;

function Feed({ scope, select }: { scope: ExecutionScope; select: Select }) {
  const [pages, move] = useState<string[]>([]);
  const [data, show] = useState<Awaited<ReturnType<typeof api.executions>>>();
  const [error, fail] = useState(false);
  const [detail, expand] = useState("");
  const [pending, busy] = useState("");
  const [unknown, warn] = useState("");
  const [revision, reload] = useState(0);
  const query = `scope=${scope}${pages.at(-1) ?? ""}`;
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const rows = await api.executions(
          query,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        );
        if (controller.signal.aborted) return;
        show(rows);
        fail(false);
        warn((id) =>
          rows.items.some((execution) => execution.id === id && execution.status !== "RUNNING")
            ? ""
            : id,
        );
        if (scope !== "history") timer = window.setTimeout(refresh, 5000);
      } catch {
        if (!controller.signal.aborted) fail(true);
      }
    }
    if (revision > 0) fail(false);
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, revision, pending, scope]);
  async function cancel(id: string) {
    busy(id);
    warn("");
    try {
      await api.cancel(id, AbortSignal.timeout(10000));
    } catch {
      warn(id);
    } finally {
      busy("");
      reload((n) => n + 1);
    }
  }
  function page(next: string[]) {
    move(next);
    show(undefined);
    expand("");
    fail(false);
  }
  const usage = data?.resources;
  const used = usage ? usage.active + usage.preparing : 0;
  const waiting =
    usage?.ownerLimit && used >= usage.ownerLimit
      ? "账号并发已满"
      : usage?.globalFull
        ? "平台并发已满"
        : "等待可用实例";
  return (
    <>
      <div className="task-nav">
        <span>第 {pages.length + 1} 页 · 按提交时间排序</span>
        <Button variant="ghost" disabled={!!pending} onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={14} />
          刷新执行记录
        </Button>
      </div>
      {usage && (used > 0 || usage.queued > 0) && (
        <small>
          我的并发 {used}
          {usage.ownerLimit ? ` / ${usage.ownerLimit}` : ""} · 准备 {usage.preparing} · 执行{" "}
          {usage.active} · 排队 {usage.queued}
        </small>
      )}
      {unknown && (
        <p role="alert">
          执行 {unknown.slice(0, 8)} 的取消结果未确认，请核对最新状态，系统不会自动重试。
        </p>
      )}
      {error ? (
        <p role="alert">读取执行记录失败，已有记录可能过期。请刷新执行记录。</p>
      ) : !data ? (
        <p role="status">正在读取执行记录…</p>
      ) : !data.items.length ? (
        <p>暂无符合条件的执行记录</p>
      ) : null}
      <div className="task-list">
        {data?.items.map((execution) => {
          const active = execution.status === "RUNNING";
          return (
            <article key={execution.id}>
              <div className="task-nav">
                <strong data-status={execution.status}>
                  {execution.status === "RUNNING"
                    ? execution.dispatched
                      ? "已派发"
                      : execution.preparing
                        ? "准备中"
                        : "排队中"
                    : labels[execution.status]}
                </strong>
                <small>
                  {active && !execution.dispatched ? (
                    <>
                      {execution.preparing ? "正在分配实例" : waiting} · 已等{" "}
                      <Elapsed compact started={execution.started} />
                    </>
                  ) : (
                    <>
                      {date.format(execution.started)} · {execution.steps} 步
                    </>
                  )}
                </small>
              </div>
              <div className="task-prompt">{execution.text}</div>
              <small>
                {execution.title} · {execution.id.slice(0, 8)}
              </small>
              <div className="task-buttons">
                <Button
                  variant="ghost"
                  aria-expanded={detail === execution.id}
                  onClick={() => expand(detail === execution.id ? "" : execution.id)}
                >
                  {detail === execution.id ? "收起详情" : "执行详情"}
                </Button>
                <Button variant="ghost" onClick={() => select(execution.sessionId)}>
                  打开会话
                </Button>
                {active && (
                  <Button
                    variant="outline"
                    disabled={!!pending || error}
                    onClick={() => void cancel(execution.id)}
                  >
                    {pending === execution.id ? "取消中…" : "取消执行"}
                  </Button>
                )}
              </div>
              {detail === execution.id && <Detail key={execution.status} execution={execution} />}
            </article>
          );
        })}
      </div>
      {(pages.length > 0 || data?.more) && (
        <div className="task-nav">
          <Button
            variant="outline"
            disabled={!pages.length || !!pending}
            onClick={() => page(pages.slice(0, -1))}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={!data?.more || !!pending}
            onClick={() => {
              const last = data?.items.at(-1);
              if (last) page([...pages, `&before=${last.started}&id=${last.id}`]);
            }}
          >
            下一页
          </Button>
        </div>
      )}
    </>
  );
}

export function TaskCenter({
  select,
  close,
  sessions,
  target,
}: {
  select: Select;
  close: () => void;
  sessions: Session[];
  target: Target;
}) {
  const [runs, setRuns] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, filter] = useState<ExecutionScope>("all");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return createPortal(
    <dialog ref={dialog} aria-label="任务中心" className="task-center" onClose={close}>
      <div className="task-nav">
        <h2>任务中心</h2>
        <Button variant="ghost" aria-label="关闭任务中心" onClick={() => dialog.current?.close()}>
          <X size={18} />
        </Button>
      </div>
      <div className="center-tabs">
        <Button variant="ghost" aria-pressed={!runs} onClick={() => setRuns(false)}>
          业务任务
        </Button>
        <Button variant="ghost" aria-pressed={runs} onClick={() => setRuns(true)}>
          执行记录
        </Button>
      </div>
      <div className="task-pane" hidden={runs}>
        <TaskBoard
          sessions={sessions}
          target={target}
          select={(id, runId) => {
            dialog.current?.close();
            select(id, runId);
          }}
        />
      </div>
      {runs && (
        <>
          <div className="task-buttons">
            {(["all", "active", "history"] as const).map((key) => (
              <Button
                key={key}
                variant="ghost"
                aria-pressed={scope === key}
                onClick={() => filter(key)}
              >
                {scopes[key]}
              </Button>
            ))}
          </div>

          <Feed
            key={scope}
            scope={scope}
            select={(id) => {
              dialog.current?.close();
              select(id);
            }}
          />
        </>
      )}
    </dialog>,
    document.body,
  );
}
