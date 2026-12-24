import { type FileInfo, projectHistory } from "@navi/protocol";
import { useEffect, useRef, useState } from "react";
import { ArtifactPanel } from "./ArtifactPanel";
import { loadProject, ProjectViewer, type ProjectViewerProps } from "./ProjectViewer";
import { network } from "./readSource";
import "./project-versions.css";

type Props = ProjectViewerProps & { busy: boolean };
export function ProjectVersions({ busy, ...props }: Props) {
  const [history, update] = useState<FileInfo[][] | null>();
  const [selected, select] = useState(0);
  const [restoring, restore] = useState(false);
  const [error, fail] = useState("");
  const [diff, setDiff] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const path = `${props.href}/project-versions`;
  const original = props.file.id;
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    async function read() {
      const response = await fetch(path, { ...network, signal });
      if (!response.ok) throw new Error();
      const list = projectHistory.parse(await response.json());
      if (!list[0].some((f) => f.id === original)) throw new Error();
      if (!controller.signal.aborted) {
        select(list.length - 1);
        update(list);
      }
    }
    read().catch(() => {
      if (!controller.signal.aborted) update(null);
    });
    return () => controller.abort();
  }, [path, original]);
  if (history === undefined)
    return (
      <ArtifactPanel {...props} title="项目预览" controls={null}>
        <p role="status">正在读取项目版本…</p>
      </ArtifactPanel>
    );
  if (history === null)
    return (
      <ProjectViewer
        {...props}
        versionControls={<span title="版本历史不可用，可编辑并下载 ZIP">原始文件</span>}
      />
    );
  const versions = history;
  const current = versions[selected];
  const last = versions.length - 1;
  const previous = selected === last ? selected - 1 : last;
  const read = (index: number) =>
    loadProject({ ...props, project: versions[index] }, AbortSignal.timeout(15000));
  async function save(files: Record<string, string>) {
    const res = await fetch(path, {
      ...network,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        baseVersion: versions.length,
        files: Object.entries(files).map(([name, content]) => ({ name, content })),
      }),
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (res?.status === 409)
      throw new Error("已有较新版本，请先下载草稿 ZIP，再重新打开项目核对。");
    if (!res?.ok) throw new Error("未确认保存结果，请保留草稿并重试。");
    const list = projectHistory.safeParse(await res.json().catch(() => null));
    if (!list.success) throw new Error("未确认保存结果，请保留草稿并重试。");
    update(list.data);
    select(list.data.length - 1);
  }
  async function recover() {
    if (!window.confirm(`将版本 ${selected + 1} 恢复为最新内容？现有版本会保留。`)) return;
    restore(true);
    fail("");
    props.onStatus?.({ dirty: false, saving: true });
    try {
      await save(
        await read(selected).catch(() => {
          throw new Error("读取历史文件失败，请重试。");
        }),
      );
    } catch (e) {
      fail(e instanceof Error ? e.message : "恢复失败，请重试。");
    } finally {
      restore(false);
      props.onStatus?.({ dirty: false, saving: false });
    }
  }
  async function compare() {
    setDiff("正在对比…");
    dialog.current?.showModal();
    try {
      const [before, after, { createTwoFilesPatch }] = await Promise.all([
        read(previous),
        read(selected),
        import("diff"),
      ]);
      setDiff(
        Object.keys(after)
          .filter((name) => before[name] !== after[name])
          .map(
            (name) =>
              createTwoFilesPatch(name, name, before[name], after[name], undefined, undefined, {
                context: 3,
                timeout: 100,
                maxEditLength: 2000,
              }) ?? `${name} 差异较大，请下载源码核对。`,
          )
          .join("\n") || "两个版本内容相同。",
      );
    } catch {
      setDiff("无法读取或校验文件，请关闭后重试。");
    }
  }
  return (
    <ProjectViewer
      {...props}
      key={selected}
      project={current}
      readOnly={selected !== last}
      onSave={selected === last ? save : undefined}
      versionControls={
        <>
          <select
            aria-label="项目版本"
            value={selected}
            disabled={busy || restoring}
            onChange={(e) => {
              fail("");
              select(Number(e.target.value));
            }}
          >
            {versions.map((entries, i) => (
              <option key={entries.map((file) => file.id).join(",")} value={i}>
                v{i + 1}
                {i === last ? " · 最新" : ""}
              </option>
            ))}
          </select>
          {last > 0 && (
            <button type="button" disabled={busy || restoring} onClick={compare}>
              对比
            </button>
          )}
          {selected !== last && (
            <button type="button" disabled={busy || restoring} onClick={recover}>
              恢复此版
            </button>
          )}
          {error && <span role="alert">{error}</span>}
          <dialog
            ref={dialog}
            aria-label="项目差异"
            className="project-diff"
            onKeyDown={(e) => e.stopPropagation()}
          >
            <div>
              <strong>
                v{previous + 1} → v{selected + 1}
              </strong>
              <button type="button" onClick={() => dialog.current?.close()}>
                关闭对比
              </button>
            </div>
            <pre>{diff}</pre>
          </dialog>
        </>
      }
    />
  );
}
