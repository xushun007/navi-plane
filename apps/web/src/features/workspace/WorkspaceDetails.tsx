import {
  workspaceLimits as cloudLimits,
  localWorkspaceLimits,
  type ScheduledImpact,
  scheduledImpact,
  session,
  type WorkList,
  type WorkspaceInfo,
  workspaceGit,
  workspaceInfo,
} from "@navi/protocol/public";
import { type FormEvent, useRef, useState } from "react";
import { sessionPath } from "../../shared/sessionPath";
import { Button } from "../../shared/ui/Button";
import { ParallelTasks } from "./ParallelTasks";

type Props = {
  list: WorkList;
  resumeSession?: string;
  refresh: () => Promise<void>;
  changed: (workspace: WorkspaceInfo) => void;
};
type Action = "archive" | "resume" | "git" | "sessions";
const MiB = 2 ** 20;

function usage(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MiB) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / MiB).toFixed(2)} MiB`;
}

export function WorkspaceDetails({
  list: { entries, workspace, running },
  resumeSession,
  refresh,
  changed,
}: Props) {
  const details = useRef<HTMLDetailsElement>(null);
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState("");
  const [warning, setWarning] = useState<{ from: string; to?: string; impact: ScheduledImpact }>();
  const impact =
    warning && warning.from === workspace?.sessionId && warning.to === resumeSession
      ? warning.impact
      : undefined;
  const archived = workspace?.status === "archived";
  const workspaceLimits = workspace ? cloudLimits : localWorkspaceLimits;
  const git = workspace?.git;
  const direct = workspace?.workRoot === "volume";
  const repo = direct ? "/work/repo" : "/mnt/data/repo";
  const disabled = running || !!pending;
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);

  async function update(action: Action, binding?: WorkspaceInfo["git"]) {
    if (disabled || !workspace) return;
    setWarning(undefined);
    setPending(action);
    setError("");
    let confirmed = false;
    try {
      const body =
        action === "sessions"
          ? {
              requestId: crypto.randomUUID(),
              acknowledged: impact,
              fromSessionId: workspace.sessionId,
              sessionId: resumeSession,
            }
          : (binding ?? {});
      const response = await fetch(`/v1/workspaces/${encodeURIComponent(workspace.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) {
        if (action === "sessions") {
          const next = session.parse(await response.json());
          if (next.id === workspace.sessionId || (resumeSession && next.id !== resumeSession))
            throw new Error();
          // A late response must not reopen a panel or conversation the user left.
          if (!details.current) return;
          changed({ ...workspace, sessionId: next.id });
          if (!resumeSession) location.assign(sessionPath(next.id));
          confirmed = true;
          return;
        }
        const result = workspaceInfo.parse(await response.json());
        if (result.id !== workspace.id) throw new Error();
        changed(result);
        confirmed = true;
        return;
      }
      if (response.status === 409 && action === "sessions") {
        const { code, impact: affected } = await response.json();
        if (code === "SCHEDULED_TASKS" && workspace.sessionId && details.current) {
          setWarning({
            from: workspace.sessionId,
            to: resumeSession,
            impact: scheduledImpact.parse(affected),
          });
          confirmed = true;
          return;
        }
        setError(
          code === "SESSION_BUSY"
            ? "工作区正在使用，请等待任务或沙箱操作结束，或关闭终端后重试。"
            : code === "WORKSPACE_ARCHIVED"
              ? "工作区已归档，恢复后可切换对话。"
              : "工作区状态已变更，请核对当前对话后重试。",
        );
      } else if (response.status === 409) setError("工作区正在使用或状态已变更，请核对后重试。");
      else if (action === "git" && response.status === 400)
        setError("请检查仓库地址、分支名和提交 SHA。");
      else if (response.status === 403 || response.status === 404)
        setError("无权操作或工作区不可用。");
      else throw new Error();
    } catch {
      setError("未收到有效确认，请核对刷新后的工作区状态。");
    } finally {
      if (!confirmed && details.current) await refresh();
      setPending(undefined);
    }
  }

  function bind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const result = workspaceGit.safeParse({
      repo: fields.get("repo"),
      branch: fields.get("branch"),
      baseCommit: fields.get("baseCommit"),
    });
    if (!result.success) {
      setError("请使用公开 GitHub 仓库的 HTTPS 地址、有效的新分支名和 40 位小写提交 SHA。");
      return;
    }
    void update("git", result.data);
  }

  return (
    <details ref={details} className="work-details" open={!!resumeSession}>
      <summary>
        {archived ? "已归档 · 恢复工作区" : workspace ? "工作区管理" : "工作区容量"} ·{" "}
        {direct ? (
          `/work · 持久化 · 可见 ${entries.length} 项`
        ) : (
          <>
            {usage(bytes)} / {workspaceLimits.maxBytes / MiB} MiB · {entries.length} /{" "}
            {workspaceLimits.maxEntries} 项
          </>
        )}
      </summary>
      <div className="work-settings">
        {direct ? (
          <span>
            /work 直接持久化。文件面板仅展示不超过 2 MiB 的普通文件，Git 元数据和依赖缓存隐藏。
          </span>
        ) : (
          <span>/work 包含文件和目录，单文件最多 {workspaceLimits.maxFileBytes / MiB} MiB。</span>
        )}
        {workspace?.sessionId && !archived && (
          <>
            <span>
              {resumeSession ? (
                <>
                  此对话只读。切回后，<a href={sessionPath(workspace.sessionId)}>当前对话</a>
                  将变为只读。
                </>
              ) : (
                "沿用工作区文件，重新开始对话。原对话保留，切回后可继续写入。"
              )}
              {resumeSession && running && "请等待任务结束后再切换。"}
            </span>
            {impact && (
              <span role="alert">
                当前对话有 {impact.count} 个待调度任务，最早于{" "}
                {new Date(impact.earliest).toLocaleString("zh-CN")} 到期。
                若调度时尚未切回，任务会被阻塞，需切回后手动启动。
              </span>
            )}
            <Button variant="outline" disabled={disabled} onClick={() => void update("sessions")}>
              {pending === "sessions"
                ? "切换中…"
                : impact
                  ? "仍要切换"
                  : resumeSession
                    ? "切回此对话"
                    : "在此工作区新建对话"}
            </Button>
            {impact && (
              <Button variant="outline" onClick={() => setWarning(undefined)}>
                取消切换
              </Button>
            )}
          </>
        )}
        {workspace && (!resumeSession || archived) && (
          <>
            <span>
              {archived
                ? "归档期间可查看文件，恢复后可继续任务。"
                : "归档将保留文件并暂停新任务，可随时恢复。"}
              {running && "请等待任务结束后再操作。"}
            </span>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => void update(archived ? "resume" : "archive")}
            >
              {pending === "archive" || pending === "resume"
                ? "处理中…"
                : archived
                  ? "恢复工作区"
                  : "归档工作区"}
            </Button>
          </>
        )}
        {git && (
          <div>
            <strong>已绑定 Git 仓库</strong>
            <div>{git.repo}</div>
            <div>
              工作分支 <bdi>{git.branch}</bdi>
            </div>
            <div>
              基准提交 <code>{git.baseCommit}</code>
            </div>
            首次执行云端 Bash 时尝试初始化 {repo}。工作树不随快照回滚。
          </div>
        )}
        {!resumeSession && workspace && git && (
          <ParallelTasks source={workspace.id} archived={archived} />
        )}
        {!resumeSession && workspace?.gitEligible && !archived && !git && (
          <details>
            <summary>绑定 Git 仓库</summary>
            <form onSubmit={bind} autoComplete="off" onChange={() => setError("")}>
              <label>
                公开 GitHub 仓库
                <input
                  disabled={!!pending}
                  name="repo"
                  type="url"
                  required
                  placeholder="https://github.com/owner/repo"
                />
              </label>
              <label>
                新工作分支
                <input disabled={!!pending} name="branch" required placeholder="feature/docs" />
              </label>
              <label>
                基准提交 SHA
                <input
                  disabled={!!pending}
                  name="baseCommit"
                  required
                  placeholder="40 位小写十六进制"
                />
              </label>
              <span>
                首次执行云端 Bash 时尝试拉取指定提交，在 {repo} 创建本地分支。工作树不随快照回滚。
              </span>
              <label>
                <input disabled={!!pending} type="checkbox" required />
                我已核对以上信息，了解绑定后不可更改
              </label>
              <Button type="submit" disabled={disabled}>
                {pending === "git" ? "绑定中…" : "确认绑定"}
              </Button>
            </form>
          </details>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
    </details>
  );
}
