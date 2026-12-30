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
import { ArrowLeft, ChevronRight, ListChecks, Plus, RefreshCw, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { ProjectPicker, useProjects } from "../project-context/ProjectPicker";
import { failureMessage } from "../runs/Execution";
import { RunVerification } from "../verification/RunVerification";

import { AdviceRecord, AdviceRequest, EditSuggestion } from "./TaskAdvice";
import { TaskAssignee } from "./TaskAssignee";
import { TaskStages } from "./TaskStages";
import { TaskVersions } from "./TaskVersions";

const labels = {
  ADVISING: "顾问处理中",
  WAITING: "等待前置任务",
  SCHEDULED: "等待调度",
  CHECKING: "核验交付物中",
  DRAFT: "待执行",
  RUNNING: "进行中",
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
const examples = {
  goal: "例如，核对本月订单与退款记录",
  inputVersion: "例如，12 月订单表 v2",
  deliverable: "例如，差异明细表和核对摘要",
  criteria: "例如，每笔差异都标明订单号、金额和原因",
};
type Props = { sessions: Session[]; target: Target; select: (id: string, runId?: string) => void };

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
        if (code === "SOURCE_UNSUPPORTED") {
          fail("固定提交需要支持本地 Bash 的执行目标。");
          return;
        }
        if (code === "INVALID_TASK_RESULT") {
          fail("本轮结果未通过格式校验，请退回修改。");
          return;
        }
        if (code === "INVALID_TASK_INPUT") {
          fail("输入文件不可用或版本不匹配，未启动执行。请核对原文件和 SHA-256。");
          return;
        }
        fail(
          code === "INVALID_EVIDENCE"
            ? "所选文件不可用或完整性校验失败，未发起评审。"
            : code === "BRIEF_TOO_LARGE"
              ? "顾问材料超过 60000 字符，请减少勾选文件或人工核对。"
              : code === "STALE_CONTINUATION"
                ? "会话已有更新，请先核对最新记录。"
                : code === "SANDBOX_UNCONFIRMED"
                  ? "上次沙箱操作尚未确认。请打开会话，在云沙箱面板核对并处理后再恢复。"
                  : code === "SESSION_BUSY"
                    ? "会话正在执行，请稍后再试。"
                    : code === "WORKSPACE_INACTIVE"
                      ? "请打开任务关联的对话，在工作区中切回此对话后再执行。"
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

function Create({
  sessions,
  created,
  parent,
}: {
  parent?: TaskDetail;
  sessions: Session[];
  created: (id: string) => void;
}) {
  const { busy, error, send } = useMutation();
  const [bound, bind] = useState("");
  const [projectId, setProjectId] = useState(parent?.spec.projectId);
  const [plan, setPlan] = useState("");
  const lines = plan
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const [invalid, mark] = useState(false);
  return (
    <form
      className="task-create"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const stages = lines;
        const start = String(data.get("startAt") ?? "");
        const dependsOn = String(data.get("dependsOn") ?? "")
          .split(/[\s,，]+/)
          .filter(Boolean);
        const stageChecks = lines.slice(0, -1).flatMap((_, i) => {
          const name = data.get(`file${i}`),
            sha256 = data.get(`hash${i}`);
          return name || sha256 ? [{ stage: i + 1, name, sha256 }] : [];
        });
        const spec = taskSpec.safeParse({
          dependsOn: dependsOn.length ? dependsOn : undefined,
          stageChecks: stageChecks.length ? stageChecks : undefined,
          maxTokens: data.get("maxTokens") ? Number(data.get("maxTokens")) : undefined,
          maxCost: data.get("amount")
            ? { currency: data.get("currency"), amount: Number(data.get("amount")) }
            : undefined,
          ...Object.fromEntries(fields.map(([k]) => [k, data.get(k)])),
          stages: stages.length ? stages : undefined,
          maxCorrections: data.get("maxCorrections")
            ? Number(data.get("maxCorrections"))
            : undefined,
          maxRuns: data.get("maxRuns") ? Number(data.get("maxRuns")) : undefined,
          startAt: start ? new Date(start).toISOString() : undefined,
          autoAccept:
            data.get("name") || data.get("sha256")
              ? { name: data.get("name"), sha256: data.get("sha256") }
              : undefined,
          parentId: parent?.id,
          projectId: bound ? undefined : projectId,
          assigneeRef: data.get("assigneeRef") || undefined,
          sessionId: data.get("sessionId") || undefined,
        });
        mark(!spec.success);
        if (!spec.success) return;
        const id = await send("", spec.data);
        if (id) created(id);
      }}
    >
      <div className="business-form">
        {parent && (
          <small>父任务 · {parent.spec.goal}。子任务独立执行和验收，默认不共享会话。</small>
        )}
        {fields.map(([name, title, max]) => (
          <label key={name}>
            {title}
            <input
              required
              name={name}
              defaultValue={name === "inputVersion" ? parent?.spec.inputVersion : undefined}
              placeholder={examples[name]}
              maxLength={max}
              pattern={".*\\S.*"}
              disabled={busy}
            />
          </label>
        ))}
        <label>
          使用哪个会话
          <select
            aria-label="使用哪个会话"
            name="sessionId"
            disabled={busy}
            onChange={(e) => bind(e.target.value)}
          >
            <option value="">首次执行时新建会话</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} · {s.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {bound ? (
          <ProjectPicker id={sessions.find((s) => s.id === bound)?.projectId} />
        ) : (
          <ProjectPicker id={projectId} onChange={setProjectId} disabled={busy} />
        )}
        {!bound && <TaskAssignee busy={busy} />}
        <small>
          {bound && "沿用所选会话的历史消息和工作区。"}未设置定时启动时，保存后需手动执行。
        </small>
        <details>
          <summary>阶段、调度与验收（可选）</summary>
          <div className="business-form">
            <label>
              阶段指令（每行一个阶段，最多 160 字）
              <textarea
                name="stages"
                rows={3}
                disabled={busy}
                value={plan}
                onChange={(e) => setPlan(e.target.value)}
              />
            </label>
            <Button
              variant="outline"
              disabled={busy || !!plan.trim()}
              onClick={() =>
                setPlan(
                  "核对输入版本和现有资料，列出缺口、风险与执行计划。\n按已确认的计划制作交付物，记录改动与未完成项。\n逐项核对验收标准，提供最终交付物和可复核的验证证据。",
                )
              }
            >
              按准备、执行、验收拆分
            </Button>
            <small>中间阶段默认人工验收。通过后会自动执行下一阶段，可能产生费用。</small>
            {lines.slice(0, -1).map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Reset the check if its stage number or instruction changes.
              <details key={`${i}-${line}`}>
                <summary>阶段 {i + 1} 自动验收（可选）</summary>
                <label>
                  阶段 {i + 1} 文件名
                  <input name={`file${i}`} disabled={busy} />
                </label>
                <label>
                  阶段 {i + 1} SHA-256
                  <input name={`hash${i}`} disabled={busy} />
                </label>
                <small>填入两项即授权在本轮唯一输出匹配后自动执行下一阶段。</small>
              </details>
            ))}
            <label>
              前置任务 ID（可选，多个用逗号分隔）
              <textarea name="dependsOn" rows={2} disabled={busy} />
            </label>
            <small>
              可在任务详情复制 ID。前置任务全部交付后才可启动，定时任务到期后会继续等待。
            </small>
            <label>
              定时启动（本地时间）
              <input type="datetime-local" name="startAt" disabled={busy} />
            </label>
            <small>
              定时启动需填写阶段指令，并指派智能体或绑定会话。到期后自动执行，可能产生费用。
            </small>
            <label>
              最多执行次数
              <input type="number" min={1} step={1} name="maxRuns" disabled={busy} />
            </label>
            <small>次数不能少于阶段数。规划、评审、失败、停止和重试都占用次数。</small>
            <label>
              累计 Token 阈值
              <input name="maxTokens" type="number" step="1" min="1" disabled={busy} />
            </label>
            <label>
              累计费用阈值
              <input name="amount" type="number" step="any" min="0" disabled={busy} />
            </label>
            <label>
              费用币种
              <select name="currency" disabled={busy}>
                <option>USD</option>
                <option>CNY</option>
              </select>
            </label>
            <small>
              按已结束轮次的用量判断。达到阈值或缺少对应数据时停止后续执行，单轮可能超额。
            </small>
            <label>
              自动验收文件名
              <input name="name" placeholder="report.md" disabled={busy} />
            </label>
            <label>
              预期 SHA-256
              <input name="sha256" maxLength={64} disabled={busy} />
            </label>
            <small>
              同时填写两项即启用最终自动交付。仅当最后一轮成功且唯一输出文件完全匹配时通过，不匹配时默认转人工验收。
            </small>
            <label>
              文件验收不匹配时自动纠错
              <select name="maxCorrections" disabled={busy} defaultValue="">
                <option value="">关闭，交给我处理</option>
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    全任务最多 {n} 次
                  </option>
                ))}
              </select>
            </label>
            <small>
              需配置阶段或最终文件验收。开启后，文件不符会自动启动新一轮修正，计入预算并可能产生费用。中断、失败和人工退回不会触发。
            </small>
          </div>
        </details>
      </div>
      <div className="task-save">
        {error && <span role="alert">{error}</span>}
        {invalid && (
          <span role="alert">
            请检查必填项、阶段长度、前置任务 ID、定时依赖、预算和验收文件配置。
          </span>
        )}
        <Button type="submit" disabled={busy}>
          保存任务
        </Button>
      </div>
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
      {run.failure && <p>{failureMessage(run.failure)}</p>}
      {run.status !== "SUCCEEDED" && run.status !== "RUNNING" && (
        <small>
          步骤记录 · {run.steps.filter((s) => s.status === "success").length} 成功 ·{" "}
          {run.steps.filter((s) => s.status === "failed").length} 失败 ·{" "}
          {run.steps.filter((s) => s.status === "running").length} 结果未确认
          {run.answer && " · 以下为未完成的答复"}
        </small>
      )}
      <p>
        {run.answer.slice(0, 2000)}
        {run.answer.length > 2000 ? "…（在会话中查看全文）" : ""}
      </p>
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
  const [pendingRevision, setPendingRevision] = useState<number>();
  const assigning = pendingRevision === item.revision;
  const [draft, write] = useState<string>();
  const [resume, setResume] = useState(false);
  const [stopping, stop] = useState(false);
  const [unknown, warn] = useState(false);
  const { id, status, revision, attempts, sessionId } = item;
  const executor = item.executor ?? target;
  const review = status === "REVIEW";
  const current = attempts[0];
  const recoverable =
    status === "BLOCKED" &&
    current?.stage === item.stage &&
    ["FAILED", "INTERRUPTED", "CANCELLED"].includes(current.status);
  const nextStage = item.stage < (item.spec.stages?.length ?? 1);
  const exhausted =
    item.spec.maxRuns !== undefined && item.count + item.advice.length >= item.spec.maxRuns;
  const planned = item.spec.stages?.[item.stage - 1];
  const canRun =
    status !== "SCHEDULED" &&
    !exhausted &&
    !item.budget.reason &&
    item.prerequisites.every((p) => p.state === "delivered");
  const feedback = canRun && status === "CHANGES" ? current?.note : null;
  const note = draft ?? feedback ?? "";
  const first = status === "DRAFT" && item.count === 0;
  const fallback =
    recoverable || status === "CHANGES"
      ? undefined
      : (planned ?? (first ? "按任务说明执行。" : undefined));
  const instruction = note.trim() || fallback || "";
  const tooLong = canRun && !review && note.trim().length > 160;
  if (status === "CHECKING") return null;
  if (status === "DELIVERED" || status === "CANCELLED") return null;
  if (status === "RUNNING" || status === "ADVISING")
    return (
      <div>
        <Button
          variant="outline"
          disabled={stopping || unknown}
          onClick={async () => {
            stop(true);
            try {
              await api.cancel(
                status === "ADVISING" ? item.advice[0].id : current.id,
                AbortSignal.timeout(10000),
              );
            } catch {
              warn(true);
            } finally {
              refresh();
              stop(false);
            }
          }}
        >
          {status === "ADVISING" ? "停止顾问请求" : "停止本轮执行"}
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
        <TaskAssignee
          busy={busy}
          item={item}
          key={revision}
          pending={(changed) => setPendingRevision(changed ? revision : undefined)}
          assign={(ref) => void act({ action: "assign", revision, ref })}
        />
      )}
      {canRun && (review || !item.spec.stageChecks?.some((c) => c.stage >= item.stage)) && (
        <AdviceRequest item={item} busy={busy} act={act} />
      )}
      <EditSuggestion item={item} busy={busy} act={act} />
      {!sessionId && (
        <small>
          首次执行将创建新会话 · {executor?.agent?.name ?? executor?.model ?? "本地模拟执行"}
          {executor && "。使用模型或云沙箱可能产生费用。"}
        </small>
      )}
      {review && (
        <small>
          {nextStage
            ? "验收通过后将自动调度下一阶段，可能产生费用。"
            : "请核对本轮输出和验收标准。交付后任务关闭，后续会话不会修改验收结果。"}
        </small>
      )}
      {canRun && recoverable && (
        <>
          <small>
            第 {item.count} 轮{executionLabels[current.status]}
            。请先核对文件和外部操作，已执行的操作可能仍然生效。
          </small>
          {resume ? (
            <>
              <small>
                将在当前会话新建一轮，计入预算，可能产生费用。请确认只继续未完成的部分。
              </small>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setResume(false);
                  write("");
                }}
              >
                放弃恢复草稿
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              disabled={busy || !!note}
              onClick={() => {
                setResume(true);
                write(
                  "先核对当前工作区和上轮进展，只完成剩余工作。若外部操作结果不明，先停下向我确认。",
                );
              }}
            >
              起草恢复指令
            </Button>
          )}
        </>
      )}
      {exhausted && <small>执行次数已用完，不能再启动新一轮。</small>}
      <label>
        {resume
          ? "恢复指令"
          : review
            ? "验收意见与证据"
            : canRun
              ? "本轮指令或取消原因"
              : "取消原因"}
        <textarea
          placeholder={
            review
              ? "说明验收依据，或写下需要修改的内容"
              : canRun
                ? recoverable
                  ? "起草恢复指令，或填写新的执行指令"
                  : fallback
                    ? `留空时执行「${fallback}」`
                    : "说明这次要完成的工作"
                : "填写取消原因"
          }
          rows={2}
          maxLength={review || feedback ? 500 : 160}
          disabled={busy}
          value={note}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      {error && <span role="alert">{error}</span>}
      {tooLong ? (
        <small role="alert">本轮指令最多 160 字，请精简后再执行。原意见保留在历史中。</small>
      ) : feedback && draft === undefined ? (
        <small>已填入退回意见，可编辑后再次执行。</small>
      ) : null}
      <div className="task-buttons">
        {review ? (
          <>
            <Button
              disabled={busy || !note.trim() || item.result?.status === "invalid"}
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
                disabled={busy || assigning || !instruction || tooLong}
                onClick={() =>
                  void act({
                    action: "run",
                    revision,
                    continueFrom: resume ? current.id : undefined,
                    instruction,
                    ref: sessionId || item.executor ? null : (target?.ref ?? null),
                  })
                }
              >
                {resume
                  ? "确认恢复执行"
                  : recoverable
                    ? "按新指令执行"
                    : item.count
                      ? "再次执行"
                      : "开始执行"}
              </Button>
            )}
            {!resume && (
              <Button
                variant="outline"
                disabled={busy || !draft?.trim()}
                onClick={() => void act({ action: "cancel", revision, note })}
              >
                取消业务任务
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function TaskBoard({ sessions, target, select }: Props) {
  const [id, open] = useState("");
  const [parent, split] = useState<TaskDetail>();
  const [query, search] = useState("");
  const [status, filter] = useState("");
  const [pages, move] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const [page, show] = useState<ReturnType<typeof taskPage.parse>>();
  const projects = useProjects();
  const shown = page?.items.filter(
    (task) =>
      (!status || task.status === status) &&
      [
        task.spec.goal,
        task.spec.deliverable,
        projects.find(task.spec.projectId)?.name ?? "",
        task.executor?.agent?.name ?? "",
      ].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const [item, set] = useState<TaskDetail>();
  // Attempts are ordered by descending task ordinal, independently of session messages.
  const delivery =
    item?.status === "DELIVERED" && item.attempts[0]?.decision === "accept"
      ? item.attempts[0]
      : undefined;
  const [error, fail] = useState(false);
  const [version, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  function navigate(next: string, from?: TaskDetail) {
    split(from);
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
          if (["ADVISING", "WAITING", "SCHEDULED", "CHECKING", "RUNNING"].includes(next.status))
            timer = window.setTimeout(read, 4000);
        } else {
          const next = taskPage.parse(data);
          show(next);
          if (
            next.items.some((task) =>
              ["ADVISING", "WAITING", "SCHEDULED", "CHECKING", "RUNNING"].includes(task.status),
            )
          )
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
      <div className="task-nav task-controls">
        {id ? (
          <Button variant="ghost" onClick={() => navigate("")}>
            <ArrowLeft size={15} />
            返回任务列表
          </Button>
        ) : (
          <>
            <label className="task-search">
              <Search size={15} />
              <input
                type="search"
                aria-label="搜索任务"
                placeholder={
                  pages.length || page?.more ? "搜索本页任务" : "搜索任务、交付物或智能体"
                }
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <select
              aria-label="筛选任务状态"
              value={status}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">全部状态</option>
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <Button
              className="task-create"
              onClick={() => {
                search("");
                filter("");
                move([]);
                navigate("new");
              }}
            >
              <Plus size={16} />
              新建任务
            </Button>
          </>
        )}
        {id !== "new" && (
          <Button variant="ghost" aria-label="刷新任务" title="刷新任务" onClick={refresh}>
            <RefreshCw size={16} />
          </Button>
        )}
      </div>
      {error && <span role="alert">读取任务失败，当前内容可能已过期。</span>}
      {!id && (pages.length > 0 || page?.more) && (
        <small>第 {pages.length + 1} 页 · 搜索和筛选仅限本页</small>
      )}
      <div className="task-list" key={id || cursor || "list"}>
        {id === "new" ? (
          <Create sessions={sessions} created={navigate} parent={parent} />
        ) : id ? (
          item && (
            <>
              <article>
                {item.parent && (
                  <Button variant="ghost" onClick={() => navigate(item.parent?.id ?? "")}>
                    父任务 · {item.parent.goal}
                  </Button>
                )}
                <h3 className="task-goal">{item.spec.goal}</h3>
                <ProjectPicker id={item.spec.projectId} />
                <strong className="task-state" data-state={item.status}>
                  {labels[item.status]} · {item.count} 次执行
                </strong>
                <div className="task-spec">
                  <small>执行者</small>{" "}
                  <span>
                    {item.executor?.agent?.name ??
                      (item.sessionId ? (item.executor?.model ?? "本地模拟执行") : "暂未指派")}
                    {item.executor?.agent &&
                      ` · ${item.executor.model} · ${item.executor.ref.slice(0, 8)}`}
                  </span>
                </div>
                {!!item.assignments?.length && (
                  <details className="task-ids">
                    <summary>指派记录</summary>
                    {item.assignments.map((row) => (
                      <div key={row.revision}>
                        <small>
                          {new Date(row.at).toLocaleString()} ·{" "}
                          {row.target
                            ? `${row.target.agent.name} · ${row.target.ref.slice(0, 8)}`
                            : "取消指派"}
                        </small>
                      </div>
                    ))}
                  </details>
                )}
                {fields.slice(1).map(([name, title]) => (
                  <div className="task-spec" key={name}>
                    <small>{title}</small> <span>{item.spec[name]}</span>
                  </div>
                ))}
                <details className="task-ids">
                  <summary>任务标识</summary>
                  <small>任务 ID · {item.id}</small>
                  {item.workspaceId && (
                    <div>
                      <small>工作区 {item.workspaceId}</small>
                    </div>
                  )}
                </details>
                {item.prerequisites.map((p) => (
                  <div key={p.id}>
                    <Button variant="ghost" onClick={() => navigate(p.id)}>
                      前置 · {p.goal} ·{" "}
                      {{ waiting: "等待交付", cancelled: "已取消", delivered: "已交付" }[p.state]}
                    </Button>
                  </div>
                ))}
                {item.spec.maxTokens && (
                  <div>
                    已报告 Token · {item.budget.tokens} / {item.spec.maxTokens}
                  </div>
                )}
                {item.spec.maxCost && (
                  <div>
                    已报告费用 · {item.budget.amount} / {item.spec.maxCost.amount}{" "}
                    {item.spec.maxCost.currency}
                  </div>
                )}
                {item.budget.reason && (
                  <p>
                    {
                      {
                        TOKEN_LIMIT: "Token 已达阈值",
                        COST_LIMIT: "费用已达阈值",
                        USAGE_UNKNOWN: "用量缺失或统计不一致",
                        COST_UNKNOWN: "费用缺失、币种不符或用量统计不一致",
                      }[item.budget.reason]
                    }
                    ，不再启动新一轮。
                  </p>
                )}
                {item.result?.status === "invalid" && (
                  <p role="alert">
                    本轮结果格式不符 ·{" "}
                    {
                      {
                        TOO_LARGE: "回复超过 64 KiB",
                        INVALID_JSON: "回复不是有效的 JSON",
                        SCHEMA_MISMATCH: "字段或类型与约定不符",
                      }[item.result.reason]
                    }
                    {item.status === "REVIEW" && "，请退回修改。"}
                  </p>
                )}
                {item.result?.status === "valid" && (
                  <details>
                    <summary>结构化结果 · 格式已通过</summary>
                    <pre style={{ maxHeight: 240, overflow: "auto" }}>
                      {JSON.stringify(item.result.value, null, 2)}
                    </pre>
                  </details>
                )}
                {item.spec.inputRepository && (
                  <div>只读源码 · {item.spec.inputRepository} · 执行前核对提交</div>
                )}
                {item.spec.inputArtifact && <div>已绑定文件 · 每轮执行前核对 SHA-256</div>}
                {item.spec.stageChecks?.map((c) => (
                  <div key={c.stage}>
                    阶段 {c.stage} 自动验收 · {c.name} · SHA-256 {c.sha256}
                  </div>
                ))}
                <TaskStages item={item} status={labels[item.status]} />
                {item.dueAt && <div>计划执行 · {new Date(item.dueAt).toLocaleString()}</div>}
                {item.spec.maxRuns && (
                  <div>剩余执行次数 · {item.spec.maxRuns - item.count - item.advice.length}</div>
                )}
                {item.spec.maxCorrections && (
                  <div>
                    自动纠错 · 已用 {item.attempts.filter((a) => a.correctionOf).length} /{" "}
                    {item.spec.maxCorrections} 次
                  </div>
                )}
                {item.spec.autoAccept && (
                  <div>
                    最终自动验收 · {item.spec.autoAccept.name} · SHA-256{" "}
                    {item.spec.autoAccept.sha256}
                  </div>
                )}
                {item.dispatchError === "DEPENDENCY_CANCELLED" ? (
                  <p role="alert">前置任务已取消，无法执行。可取消本任务后重新创建。</p>
                ) : (
                  item.dispatchError &&
                  !item.budget.reason && (
                    <p role="alert">
                      调度已停止 ·{" "}
                      {item.dispatchError === "INVALID_TASK_INPUT"
                        ? "输入文件不可用或版本不匹配"
                        : item.dispatchError === "WORKSPACE_INACTIVE"
                          ? "请在工作区中切回任务关联的对话"
                          : item.dispatchError === "SOURCE_UNSUPPORTED"
                            ? "固定提交需要支持本地 Bash 的执行目标"
                            : item.dispatchError}
                      ，请处理后手动执行。
                    </p>
                  )
                )}

                {!!item.children?.length && (
                  <section className="task-children" aria-label="子任务">
                    <strong>
                      子任务 · 已交付 {item.children.filter((c) => c.state === "delivered").length}{" "}
                      / {item.children.length}
                    </strong>
                    {item.children.map((c) => (
                      <button key={c.id} type="button" onClick={() => navigate(c.id)}>
                        <span>{c.goal}</span>
                        <small>
                          {{ open: "未交付", delivered: "已交付", cancelled: "已取消" }[c.state]}
                        </small>
                        <ChevronRight size={14} />
                      </button>
                    ))}
                  </section>
                )}
                {!["DELIVERED", "CANCELLED"].includes(item.status) && (
                  <Button variant="ghost" onClick={() => navigate("new", item)}>
                    <Plus size={14} />
                    拆分子任务
                  </Button>
                )}
                {item.sessionId && (
                  <Button
                    variant="ghost"
                    onClick={() => select(item.sessionId as string, delivery?.id)}
                  >
                    打开会话
                  </Button>
                )}
                {item.cancellation && <p>取消原因 · {item.cancellation}</p>}
              </article>
              <TaskVersions key={item.id + item.count} item={item} delivery={delivery} />
              {item.advice.map((row) => (
                <AdviceRecord key={row.id} row={row} select={select} />
              ))}
              {item.attempts.map((attempt, index) => (
                <article key={attempt.id}>
                  <strong>
                    第 {item.count - index} 次执行 · {executionLabels[attempt.status]}
                  </strong>
                  {attempt.correctionOf && (
                    <small>自动纠错 · 针对第 {item.count - index - 1} 次执行</small>
                  )}
                  {item.spec.stages && (
                    <small>
                      阶段 {attempt.stage} · {attempt.scheduled ? "自动调度" : "手动启动"}
                    </small>
                  )}
                  {attempt.verificationSkipped && (
                    <p>
                      自动验收已跳过 · 当时账号已停用 ·{" "}
                      {new Date(attempt.verificationSkipped.at).toLocaleString()}
                    </p>
                  )}
                  {attempt.verification === "mismatch" && (
                    <p role="alert">
                      {item.attempts[index - 1]?.correctionOf === attempt.id
                        ? "文件验收不匹配，已启动纠错。"
                        : index === 0 && item.status === "REVIEW"
                          ? "自动验收未匹配，请人工核对交付物。"
                          : "文件验收不匹配。"}
                    </p>
                  )}
                  <div>{attempt.instruction}</div>

                  <details className="task-ids">
                    <summary>执行标识</summary>
                    <small>{attempt.id}</small>
                    {attempt.runtimeId && (
                      <div>
                        <small>运行实例 · {attempt.runtimeId}</small>
                      </div>
                    )}
                    <div>
                      <small>
                        {new Date(attempt.started).toLocaleString()}
                        {attempt.finished &&
                          ` · 耗时 ${Math.max(0, (attempt.finished - attempt.started) / 1000).toFixed(1)} 秒`}
                      </small>
                    </div>
                  </details>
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
                <Actions
                  key={item.sessionId ? item.revision : item.id}
                  item={item}
                  target={target}
                  refresh={refresh}
                />
              )}
            </>
          )
        ) : (
          page && (
            <>
              {!shown?.length && (
                <div className="task-empty">
                  <ListChecks size={28} />
                  {query || status ? (
                    <>
                      <strong>本页没有匹配的任务</strong>
                      <Button
                        variant="outline"
                        onClick={() => {
                          search("");
                          filter("");
                        }}
                      >
                        清除筛选
                      </Button>
                    </>
                  ) : (
                    <>
                      <strong>还没有业务任务</strong>
                      <span>新建任务来跟踪目标、交付物和验收进度。</span>
                    </>
                  )}
                </div>
              )}
              {shown?.map((task) => (
                <article className="task-row" key={task.id}>
                  <button type="button" title={task.spec.goal} onClick={() => navigate(task.id)}>
                    <span className="task-name">
                      <strong>{task.spec.goal}</strong>
                      <small>
                        {task.spec.projectId &&
                          `${projects.find(task.spec.projectId)?.name ?? "关联项目"} · `}
                        {task.executor?.agent && `${task.executor.agent.name} · `}
                        {task.spec.deliverable}
                      </small>
                    </span>
                    <span className="task-state" data-state={task.status}>
                      {labels[task.status]}
                    </span>
                    <small>{task.count} 次执行</small>

                    <ChevronRight size={16} aria-hidden />
                  </button>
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
