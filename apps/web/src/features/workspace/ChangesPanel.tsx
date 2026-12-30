import { submissionConflict } from "@navi/protocol/public";
import { useEffect, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { ChangeLabel, comparison, Stats } from "./ChangesCard";
import { describe, feedbackText, type Note } from "./Feedback";
import { WorkDiff } from "./WorkDiff";

type Point = "before" | "after";
const label = { before: "本轮修改前", after: "本轮修改后" };
type Comparison = Awaited<ReturnType<typeof comparison>>;
export default function ChangesPanel({
  url,
  path,
  appendDraft,
  ...panel
}: PanelProps & { url: string; path?: string; appendDraft: (text: string) => string | undefined }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [error, setError] = useState("");
  function changeNotes(next: Note[]) {
    setNotes(next);
    setError("");
  }
  function toDraft() {
    const problem = appendDraft(feedbackText(notes));
    if (problem) return setError(problem);
    changeNotes([]);
    panel.minimize();
  }
  const [data, update] = useState<Comparison | null>();
  const [revision, refresh] = useState(0);
  const [selected, select] = useState(path);
  const [split, toggle] = useState(false);
  const [point, confirm] = useState<Point>();
  const [saving, save] = useState(false);
  const [message, notify] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    update(undefined);
    if (revision > 0) confirm(undefined);
    comparison(url, ctrl.signal)
      .then((result) => {
        if (!ctrl.signal.aborted) update(result);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) update(null);
      });
    return () => ctrl.abort();
  }, [url, revision]);
  async function restore(point: Point, version: string) {
    save(true);
    notify("");
    try {
      const res = await fetch(`${url}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ point, version }),
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 409) {
        const conflict = submissionConflict.safeParse(await res.json().catch(() => null));
        notify(
          conflict.data?.code === "WORKSPACE_ARCHIVED"
            ? "工作区已归档，未还原快照。请先在工作区面板恢复工作区。"
            : "工作区已更新或正在使用，未恢复。请重新核对后操作。",
        );
      } else if (res.ok) notify(`已将 /work 恢复到${label[point]}，下次 Agent 执行 Bash 时同步。`);
      else notify("恢复失败，请确认快照可用后重试。");
    } catch {
      notify("连接中断，恢复结果未知。请先检查工作区。");
    } finally {
      save(false);
      confirm(undefined);
      refresh((v) => v + 1);
    }
  }
  if (data === "missing")
    return (
      <ArtifactPanel {...panel} title="工作区变更" controls={null}>
        <p className="artifact-hint">历史快照已不可用，请检查保留期限和挂载目录。</p>
      </ArtifactPanel>
    );
  const item = data?.changes.find((i) => i.path === selected) ?? data?.changes[0];
  return (
    <ArtifactPanel
      {...panel}
      title="工作区变更"
      minimizeLabel="收起变更"
      controls={
        <>
          <button type="button" aria-pressed={!split} onClick={() => toggle(false)}>
            统一
          </button>
          <button type="button" aria-pressed={split} onClick={() => toggle(true)}>
            并排
          </button>
        </>
      }
    >
      {message && (
        <p role="status" className="artifact-hint">
          {message}
        </p>
      )}
      {data === null ? (
        <button type="button" onClick={() => refresh(revision + 1)}>
          快照读取失败，重试
        </button>
      ) : !data ? (
        <p role="status">正在比对检查点…</p>
      ) : !item ? (
        <p>本轮没有文件变更</p>
      ) : (
        <>
          <div className="work-changes work-history">
            <strong>
              {data.changes.length} 项变更 <Stats items={data.changes} />
            </strong>
            {data.changes.map((entry) => (
              <button
                type="button"
                key={entry.path}
                aria-pressed={entry === item}
                onClick={() => select(entry.path)}
              >
                <ChangeLabel item={entry} />
              </button>
            ))}
          </div>
          <div className="work-diff-heading">
            <bdi>{item.path}</bdi>
          </div>
          <WorkDiff
            key={item.path}
            item={item}
            url={url}
            split={split}
            notes={notes}
            add={(note) => changeNotes([...notes, note])}
          />
          {notes.length > 0 && (
            <div className="work-notes">
              {notes.map((note, i) => (
                <div key={note.id}>
                  <span>{describe(note)}</span>
                  <button
                    type="button"
                    onClick={() => changeNotes(notes.filter((other) => other !== note))}
                    aria-label={`移除第 ${i + 1} 条反馈`}
                  >
                    移除
                  </button>
                </div>
              ))}
              {error && <p role="alert">{error}</p>}
              <button type="button" onClick={toDraft}>
                将 {notes.length} 条反馈加入对话草稿
              </button>
            </div>
          )}
          <div className="work-restore">
            {data.running ? (
              <>
                <span>工作区使用中，暂不可恢复</span>
                <button type="button" onClick={() => refresh(revision + 1)}>
                  重新检查
                </button>
              </>
            ) : point ? (
              <>
                <p>
                  确认恢复到{label[point]}？将替换整个
                  /work，包括其他轮次和终端保存的变更。对话与已发布产物保留，运行中的服务不会回退。下次
                  Agent 执行 Bash 时同步。
                </p>
                <button type="button" disabled={saving} onClick={() => confirm(undefined)}>
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  className="confirm"
                  onClick={() => restore(point, data.version)}
                >
                  {saving ? "正在恢复…" : "确认恢复整个工作区"}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => confirm("before")}>
                  恢复到本轮修改前
                </button>
                <button type="button" onClick={() => confirm("after")}>
                  恢复到本轮修改后
                </button>
              </>
            )}
          </div>
        </>
      )}
    </ArtifactPanel>
  );
}
