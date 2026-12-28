import {
  type Run,
  type Session,
  type Target,
  type TaskAction,
  type TaskDetail,
  type TaskSpec,
  taskDetail,
  taskPage,
  taskSpec,
  taskSummary,
} from "@navi/protocol/public";
import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { RunVerification } from "../verification/RunVerification";

const labels = {
  SCHEDULED: "等待调度",
  CHECKING: "核验交付物中",
  DRAFT: "待执行",
  RUNNING: "执行中或排队中",
  REVIEW: "待验收",
  CHANGES: "已退回",
  BLOCKED: "待处理",
  DELIVERED: "已交付",
  CANCELLED: "已取消",
};
const fields = [
  ["goal", "任务目标", 300],
  ["inputVersion", "输入版本", 120],
  ["deliverable", "预期交付物", 150],
  ["criteria", "验收标准", 200],
] as const;
type Props = { sessions: Session[]; target: Target; select: (id: string) => void };

function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const request = useRef<{ body: string; key: string }>(undefined);
  async function send(path: string, input: TaskSpec | TaskAction) {
    if (busy) return;
    const body = JSON.stringify(input);
    if (request.current?.body !== body) request.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    fail("");
    try {
      const response = await fetch(`/v1/tasks${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": request.current.key },
        body,
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 409) {
        const code = (await response.json()).code;
        fail(
          code === "SESSION_BUSY"
            ? "会话正在执行，请稍后再试。"
            : code === "WORKSPACE_ARCHIVED"
              ? "工作区已归档，请先恢复。"
              : code === "TARGET_UNAVAILABLE"
                ? "执行目标不可用。"
                : "任务状态已变化，请刷新后核对。",
        );
        return;
      }
      if (response.status === 400 || response.status === 404) {
        fail("输入无效或任务、会话不可访问。");
        return;
      }
      if (!response.ok) throw Error();
      return taskSummary.shape.id.parse((await response.json()).id);
    } catch {
      fail("未收到确认，请先刷新核对。在当前表单重试相同内容将沿用原请求编号。");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, send };
}

function Create({ sessions, created }: { sessions: Session[]; created: (id: string) => void }) {
  const { busy, error, send } = useMutation();
  const [invalid, mark] = useState(false);
  return (
    <form
      className="business-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const stages = String(data.get("stages") ?? "")
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean);
        const start = String(data.get("startAt") ?? "");
        const spec = taskSpec.safeParse({
          ...Object.fromEntries(fields.map(([k]) => [k, data.get(k)])),
          stages: stages.length ? stages : undefined,
          maxRuns: data.get("maxRuns") ? Number(data.get("maxRuns")) : undefined,
          startAt: start ? new Date(start).toISOString() : undefined,
          autoAccept:
            data.get("name") || data.get("sha256")
              ? { name: data.get("name"), sha256: data.get("sha256") }
              : undefined,
          sessionId: data.get("sessionId") || undefined,
        });
        mark(!spec.success);
        if (!spec.success) return;
        const id = await send("", spec.data);
        if (id) created(id);
      }}
    >
      {fields.map(([name, title, max]) => (
        <label key={name}>
          {title}
          <input required name={name} maxLength={max} pattern={".*\\S.*"} disabled={busy} />
        </label>
      ))}
      <label>
        执行上下文
        <select aria-label="执行上下文" name="sessionId" disabled={busy}>
          <option value="">首次执行时新建会话</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} · {s.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      <small>绑定已有会话会沿用它的上下文和工作区。未设置定时启动时，保存后需手动执行。</small>
      <details>
        <summary>阶段、调度与验收（可选）</summary>
        <div className="business-form">
          <label>
            阶段指令（每行一个阶段，最多 160 字）
            <textarea name="stages" rows={3} disabled={busy} />
          </label>
          <small>中间阶段需人工验收，通过后自动执行下一阶段。每次执行都可能产生费用。</small>
          <label>
            定时启动（本地时间）
            <input type="datetime-local" name="startAt" disabled={busy} />
          </label>
          <small>定时启动需要绑定已有会话并填写阶段指令。过去的时间会立即调度。</small>
          <label>
            最多执行次数
            <input type="number" min={1} step={1} name="maxRuns" disabled={busy} />
          </label>
          <small>次数不能少于阶段数。失败、停止和重试都占用次数。</small>
          <label>
            自动验收文件名
            <input name="name" placeholder="report.md" disabled={busy} />
          </label>
          <label>
            预期 SHA-256
            <input name="sha256" maxLength={64} disabled={busy} />
          </label>
          <small>
            同时填写两项即启用最终自动交付。仅当最后一轮成功且唯一输出文件完全匹配时通过，其他成功结果转人工验收。
          </small>
        </div>
      </details>
      {error && <span role="alert">{error}</span>}
      {invalid && <span role="alert">请检查必填项、阶段长度、定时依赖、次数和验收文件配置。</span>}
      <Button type="submit" disabled={busy}>
        保存任务
      </Button>
    </form>
  );
}

const executionLabels = {
  RUNNING: "执行中",
  SUCCEEDED: "执行成功",
  FAILED: "执行失败",
  INTERRUPTED: "执行中断",
  CANCELLED: "执行已取消",
};
function PastEvidence({ id }: { id: string }) {
  const [open, show] = useState(false);
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary>执行结果</summary>
      {open && <Evidence id={id} />}
    </details>
  );
}
function Evidence({ id }: { id: string }) {
  const [run, set] = useState<Run>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api
      .execution(id, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      .then((row) => {
        if (row.id !== id) throw Error();
        if (!controller.signal.aborted) set(row);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [id]);
  if (failed) return <p role="alert">无法读取执行结果，请打开会话核对。</p>;
  if (!run) return <p>读取执行结果…</p>;
  return (
    <div className="task-detail">
      {run.failure && <p>{run.failure}</p>}
      <p>
        {run.answer.slice(0, 2000)}
        {run.answer.length > 2000 ? "…（在会话中查看全文）" : ""}
      </p>
      {run.files
        .filter((file) => file.kind === "output")
        .map((file) => (
          <div key={file.id}>
            {file.name} · {file.bytes} 字节
          </div>
        ))}
      <RunVerification run={run} />
    </div>
  );
}

function Actions({
  item,
  target,
  refresh,
}: {
  item: TaskDetail;
  target: Target;
  refresh: () => void;
}) {
  const { busy, error, send } = useMutation();
  const [note, write] = useState("");
  const [stopping, stop] = useState(false);
  const [unknown, warn] = useState(false);
  const { id, status, revision, attempts, sessionId } = item;
  const review = status === "REVIEW";
  const current = attempts[0];
  const nextStage = item.stage < (item.spec.stages?.length ?? 1);
  const exhausted = item.spec.maxRuns !== undefined && item.count >= item.spec.maxRuns;
  const planned = item.spec.stages?.[item.stage - 1];
  const canRun = status !== "SCHEDULED" && !exhausted;
  if (status === "CHECKING") return null;
  if (status === "DELIVERED" || status === "CANCELLED") return null;
  if (status === "RUNNING")
    return (
      <div>
        <Button
          variant="outline"
          disabled={stopping || unknown}
          onClick={async () => {
            stop(true);
            try {
              await api.cancel(current.id, AbortSignal.timeout(10000));
            } catch {
              warn(true);
            } finally {
              refresh();
              stop(false);
            }
          }}
        >
          停止本轮执行
        </Button>
        {unknown && <span role="alert">取消结果未知，请刷新后核对。</span>}
      </div>
    );
  async function act(input: TaskAction) {
    if (await send(`/${id}/actions`, input)) refresh();
  }
  return (
    <div className="business-form">
      {!sessionId && (
        <small>
          首次执行将创建新会话 · {target?.model ?? "本地模拟执行"}
          。使用真实模型或云沙箱可能产生费用。
        </small>
      )}
      {review && (
        <small>
          {nextStage
            ? "验收通过后将自动调度下一阶段，可能产生费用。"
            : "请核对本轮输出和验收标准。交付后任务关闭，后续会话不会修改验收结果。"}
        </small>
      )}
      {exhausted && <small>执行次数已用完，不能再启动新一轮。</small>}
      <label>
        {review ? "验收意见与证据" : canRun ? "本轮指令或取消原因" : "取消原因"}
        <textarea
          placeholder={!review && canRun ? planned : undefined}
          rows={2}
          maxLength={review ? 500 : 160}
          disabled={busy}
          value={note}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      {error && <span role="alert">{error}</span>}
      <div className="task-buttons">
        {review ? (
          <>
            <Button
              disabled={busy || !note.trim()}
              onClick={() => void act({ action: "accept", revision, runId: current.id, note })}
            >
              {nextStage ? "通过并启动下一阶段" : "验收通过并交付"}
            </Button>
            <Button
              variant="outline"
              disabled={busy || !note.trim()}
              onClick={() => void act({ action: "reject", revision, runId: current.id, note })}
            >
              退回修改
            </Button>
          </>
        ) : (
          <>
            {canRun && (
              <Button
                disabled={busy || (!note.trim() && !planned)}
                onClick={() =>
                  void act({
                    action: "run",
                    revision,
                    instruction: note.trim() || planned || "",
                    ref: sessionId ? null : (target?.ref ?? null),
                  })
                }
              >
                {item.count ? "再次执行" : "开始执行"}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy || !note.trim()}
              onClick={() => void act({ action: "cancel", revision, note })}
            >
              取消业务任务
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function TaskBoard({ sessions, target, select }: Props) {
  const [id, open] = useState("");
  const [pages, move] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const [page, show] = useState<ReturnType<typeof taskPage.parse>>();
  const [item, set] = useState<TaskDetail>();
  const [error, fail] = useState(false);
  const [version, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  function navigate(next: string) {
    set(undefined);
    show(undefined);
    fail(false);
    open(next);
  }
  useEffect(() => {
    if (id === "new") return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      try {
        const res = await fetch(`/v1/tasks${id ? `/${id}` : cursor ? `?before=${cursor}` : ""}`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (id) {
          const next = taskDetail.parse(data);
          if (next.id !== id) throw Error();
          set(next);
          if (["SCHEDULED", "CHECKING", "RUNNING"].includes(next.status))
            timer = window.setTimeout(read, 4000);
        } else {
          const next = taskPage.parse(data);
          show(next);
          if (next.items.some((task) => ["SCHEDULED", "CHECKING", "RUNNING"].includes(task.status)))
            timer = window.setTimeout(read, 5000);
        }
        fail(false);
      } catch {
        if (!controller.signal.aborted) fail(true);
      }
    }
    if (version > 0) fail(false);
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, cursor, version]);
  return (
    <>
      <div className="task-nav">
        {id ? (
          <Button variant="ghost" onClick={() => navigate("")}>
            返回任务列表
          </Button>
        ) : (
          <Button
            onClick={() => {
              move([]);
              navigate("new");
            }}
          >
            新建任务
          </Button>
        )}
        {id !== "new" && (
          <Button variant="outline" onClick={refresh}>
            刷新任务
          </Button>
        )}
      </div>
      {error && <span role="alert">读取任务失败，当前内容可能已过期。</span>}
      <div className="task-list">
        {id === "new" ? (
          <Create sessions={sessions} created={navigate} />
        ) : id ? (
          item && (
            <>
              <article>
                <strong>
                  {labels[item.status]} · {item.count} 次执行
                </strong>
                {fields.map(([name, title]) => (
                  <div key={name}>
                    <small>{title}</small> <span>{item.spec[name]}</span>
                  </div>
                ))}
                {item.spec.stages && (
                  <div>
                    阶段 {item.stage} / {item.spec.stages.length}
                    <ol>
                      {item.spec.stages.map((line, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: Stage numbers are immutable identifiers.
                        <li key={`${i}-${line}`}>
                          {i + 1 === item.stage ? <strong>{line}</strong> : line}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {item.dueAt && <div>计划执行 · {new Date(item.dueAt).toLocaleString()}</div>}
                {item.spec.maxRuns && <div>剩余执行次数 · {item.spec.maxRuns - item.count}</div>}
                {item.spec.autoAccept && (
                  <div>
                    最终自动验收 · {item.spec.autoAccept.name} · SHA-256{" "}
                    {item.spec.autoAccept.sha256}
                  </div>
                )}
                {item.dispatchError && (
                  <p role="alert">调度已停止 · {item.dispatchError}，请处理后手动执行。</p>
                )}
                {item.workspaceId && <small>工作区 {item.workspaceId}</small>}
                {item.sessionId && (
                  <Button variant="ghost" onClick={() => select(item.sessionId as string)}>
                    打开会话
                  </Button>
                )}
                {item.cancellation && <p>取消原因 · {item.cancellation}</p>}
              </article>
              {item.attempts.map((attempt, index) => (
                <article key={attempt.id}>
                  <strong>
                    第 {item.count - index} 次执行 · {executionLabels[attempt.status]}
                  </strong>
                  {item.spec.stages && (
                    <small>
                      阶段 {attempt.stage} · {attempt.scheduled ? "自动调度" : "手动启动"}
                    </small>
                  )}
                  {attempt.verification === "mismatch" && (
                    <p role="alert">自动验收未匹配，请人工核对交付物。</p>
                  )}
                  <div>{attempt.instruction}</div>
                  <small>{attempt.id}</small>
                  {index === 0 && attempt.status !== "RUNNING" ? (
                    <Evidence key={attempt.status} id={attempt.id} />
                  ) : (
                    index > 0 && <PastEvidence id={attempt.id} />
                  )}
                  {attempt.decision && (
                    <p>
                      {attempt.decision === "accept" ? "验收通过" : "退回修改"} · {attempt.note}{" "}
                      <small>{attempt.reviewedAt}</small>
                    </p>
                  )}
                </article>
              ))}
              {!error && (
                <Actions key={item.revision} item={item} target={target} refresh={refresh} />
              )}
            </>
          )
        ) : (
          page && (
            <>
              {!page.items.length && <p>还没有业务任务。普通对话可在「执行记录」中查看。</p>}
              {page.items.map((task) => (
                <article key={task.id}>
                  <div className="task-nav">
                    <strong>{labels[task.status]}</strong>
                    <small>{task.count} 次执行</small>
                  </div>
                  <p className="task-prompt">{task.spec.goal}</p>
                  <div>{task.spec.deliverable}</div>
                  <Button variant="outline" onClick={() => navigate(task.id)}>
                    查看任务
                  </Button>
                </article>
              ))}
              <div className="task-nav">
                {!!pages.length && (
                  <Button
                    onClick={() => {
                      show(undefined);
                      move(pages.slice(0, -1));
                    }}
                  >
                    上一页
                  </Button>
                )}
                {page.more && (
                  <Button
                    onClick={() => {
                      show(undefined);
                      move([...pages, page.items[page.items.length - 1].id]);
                    }}
                  >
                    下一页
                  </Button>
                )}
              </div>
            </>
          )
        )}
        {!error && id !== "new" && !item && !page && <p role="status">正在读取任务…</p>}
      </div>
    </>
  );
}
