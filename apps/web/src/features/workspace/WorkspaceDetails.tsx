import {
  workspaceLimits as cloudLimits,
  localWorkspaceLimits,
  type WorkList,
  type WorkspaceInfo,
  workspaceGit,
  workspaceInfo,
} from "@navi/protocol/public";
import { type FormEvent, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { ParallelTasks } from "./ParallelTasks";

type Props = {
  list: WorkList;
  refresh: () => Promise<void>;
  changed: (workspace: WorkspaceInfo) => void;
};
type Action = "archive" | "resume" | "git";
const MiB = 2 ** 20;

function usage(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MiB) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / MiB).toFixed(2)} MiB`;
}

export function WorkspaceDetails({
  list: { entries, workspace, running },
  refresh,
  changed,
}: Props) {
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState("");
  const archived = workspace?.status === "archived";
  const workspaceLimits = workspace ? cloudLimits : localWorkspaceLimits;
  const git = workspace?.git;
  const direct = workspace?.workRoot === "volume";
  const repo = direct ? "/work/repo" : "/mnt/data/repo";
  const disabled = running || !!pending;
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);

  async function update(action: Action, binding?: WorkspaceInfo["git"]) {
    if (disabled || !workspace) return;
    setPending(action);
    setError("");
    let confirmed = false;
    try {
      const response = await fetch(`/v1/workspaces/${encodeURIComponent(workspace.id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(binding ?? {}),
        signal: AbortSignal.timeout(30000),
      });
      if (response.ok) {
        const result = workspaceInfo.parse(await response.json());
        if (result.id !== workspace.id) throw new Error();
        changed(result);
        confirmed = true;
        return;
      }
      if (response.status === 409) setError("工作区正在使用或状态已变更，请核对后重试。");
      else if (action === "git" && response.status === 400)
        setError("请检查仓库地址、分支名和提交 SHA。");
      else if (response.status === 403 || response.status === 404)
        setError("无权操作或工作区不可用。");
      else throw new Error();
    } catch {
      setError("未收到有效确认，请核对刷新后的工作区状态。");
    } finally {
      if (!confirmed) await refresh();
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
    <details className="work-details">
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
        {workspace && (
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
        {workspace && git && <ParallelTasks source={workspace.id} archived={archived} />}
        {workspace?.gitEligible && !archived && !git && (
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
