import { type FileInfo, projectHistory } from "@navi/protocol/public";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HighlightedCode } from "../../shared/code/HighlightedCode";
import { ArtifactPanel } from "../artifacts/ArtifactPanel";
import type { ArtifactSelection } from "../artifacts/ArtifactWorkspace";
import { network } from "../artifacts/readSource";
import { loadProject, ProjectViewer, type ProjectViewerProps } from "./ProjectViewer";
import "./project-versions.css";

type Props = ProjectViewerProps & {
  onSelection: (value: ArtifactSelection | null) => void;
};
export function ProjectVersions({ onSelection, ...props }: Props) {
  const [verified, setVerified] = useState<FileInfo[]>();
  const [history, update] = useState<FileInfo[][] | null>();
  const [selected, select] = useState(0);
  const [diff, setDiff] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const path = `${props.href}/project-versions`;
  const original = props.file.id;
  const [refreshPending, setRefreshPending] = useState(false);
  // A review can publish a new version while the version history is still loading.
  useEffect(() => {
    const changed = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.fileId === original)
        setRefreshPending(true);
    };
    window.addEventListener("navi:project-saved", changed);
    return () => window.removeEventListener("navi:project-saved", changed);
  }, [original]);
  useEffect(() => {
    if (refreshPending && history !== undefined) {
      setRefreshPending(false);
      update(undefined);
      setVerified(undefined);
    }
  }, [refreshPending, history]);

  const manifest = history?.[selected];
  const entry = manifest?.find((f) => f.name === props.file.name);
  useLayoutEffect(() => {
    onSelection(
      entry && manifest && verified === manifest && !refreshPending
        ? {
            file: entry,
            href: props.href,
            project: manifest,
            fileId: original,
            baseId: entry.id,
            version: selected + 1,
            latest: selected + 1 === history?.length,
          }
        : null,
    );
  }, [
    onSelection,
    entry,
    manifest,
    verified,
    refreshPending,
    props.href,
    original,
    selected,
    history?.length,
  ]);
  useEffect(() => {
    if (history !== undefined) return;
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
  }, [path, original, history]);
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
        versionControls={<span title="版本历史不可用，可查看原始文件并下载 ZIP">原始文件</span>}
      />
    );
  const versions = history;
  const current = versions[selected];
  const last = versions.length - 1;
  const previous = selected === last ? selected - 1 : last;
  const read = (index: number) =>
    loadProject({ ...props, project: versions[index] }, AbortSignal.timeout(15000));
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
      onVerified={setVerified}
      versionControls={
        <>
          <select
            aria-label="项目版本"
            value={selected}
            onChange={(e) => {
              setVerified(undefined);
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
            <button type="button" onClick={compare}>
              对比
            </button>
          )}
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
            <pre>
              <HighlightedCode name="changes.diff" source={diff} />
            </pre>
          </dialog>
        </>
      }
    />
  );
}
