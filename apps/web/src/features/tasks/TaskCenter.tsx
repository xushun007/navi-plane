import type { Run, TaskScope, TaskSummary } from "@navi/protocol/public";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { RunVerification } from "../verification/RunVerification";
import "./tasks.css";

const scopes = { all: "全部", active: "进行中", history: "已结束" };
const labels = { SUCCEEDED: "已完成", FAILED: "失败", CANCELLED: "已取消", INTERRUPTED: "已中断" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });

function Detail({ task }: { task: TaskSummary }) {
  const [item, set] = useState<Run>();
  const [error, fail] = useState(false);
  const { id, sessionId, status } = task;
  useEffect(() => {
    const controller = new AbortController();
    api
      .task(id, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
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

type Select = (id: string) => void;

function Feed({ scope, select }: { scope: TaskScope; select: Select }) {
  const [pages, move] = useState<string[]>([]);
  const [data, show] = useState<Awaited<ReturnType<typeof api.tasks>>>();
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
        const rows = await api.tasks(
          query,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        );
        if (controller.signal.aborted) return;
        show(rows);
        fail(false);
        warn((id) =>
          rows.items.some((task) => task.id === id && task.status !== "RUNNING") ? "" : id,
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
  return (
    <>
      <div className="task-nav">
        <span>第 {pages.length + 1} 页 · 按提交时间排序</span>
        <Button variant="ghost" disabled={!!pending} onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={14} />
          刷新任务
        </Button>
      </div>
      {unknown && (
        <p role="alert">
          任务 {unknown.slice(0, 8)} 的取消结果未确认，请核对最新状态，系统不会自动重试。
        </p>
      )}
      {error ? (
        <p role="alert">读取任务失败，已有记录可能过期。请刷新任务。</p>
      ) : !data ? (
        <p role="status">正在读取任务…</p>
      ) : !data.items.length ? (
        <p>暂无符合条件的任务</p>
      ) : null}
      <div className="task-list">
        {data?.items.map((task) => {
          const active = task.status === "RUNNING";
          return (
            <article key={task.id}>
              <div className="task-nav">
                <strong data-status={task.status}>
                  {task.status === "RUNNING"
                    ? task.dispatched
                      ? "已派发"
                      : "排队中"
                    : labels[task.status]}
                </strong>
                <small>
                  {date.format(task.started)} · {task.steps} 步
                </small>
              </div>
              <div className="task-prompt">{task.text}</div>
              <small>
                {task.title} · {task.id.slice(0, 8)}
              </small>
              <div className="task-buttons">
                <Button
                  variant="ghost"
                  aria-expanded={detail === task.id}
                  onClick={() => expand(detail === task.id ? "" : task.id)}
                >
                  {detail === task.id ? "收起详情" : "任务详情"}
                </Button>
                <Button variant="ghost" onClick={() => select(task.sessionId)}>
                  打开会话
                </Button>
                {active && (
                  <Button
                    variant="outline"
                    disabled={!!pending || error}
                    onClick={() => void cancel(task.id)}
                  >
                    {pending === task.id ? "取消中…" : "取消任务"}
                  </Button>
                )}
              </div>
              {detail === task.id && <Detail key={task.status} task={task} />}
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

export function TaskCenter({ select, close }: { select: Select; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope, filter] = useState<TaskScope>("all");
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
    </dialog>,
    document.body,
  );
}
