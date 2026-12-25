import type { WorkList } from "@navi/protocol/public";
import { Download, FolderOpen, PanelLeft, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { FileTree } from "./FileTree";
import { explain, workspaceFiles } from "./files";
import { WorkspaceEditor } from "./WorkspaceEditor";
import { canPreview, WorkspacePreview } from "./WorkspacePreview";
import "./workspace.css";

type Props = PanelProps & {
  id: string;
  revision: string;
  onStatus: (status: { dirty: boolean; saving: boolean }) => void;
};
type Draft = { path: string; version: string; base: string; value: string };
type Mode = "source" | "diff" | "preview";

function download(path: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = path.split("/").pop() ?? "draft";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function WorkspacePanel({ id, revision, onStatus, ...panel }: Props) {
  const api = useMemo(() => workspaceFiles(id), [id]);
  const [list, setList] = useState<WorkList>();
  const [error, fail] = useState("");
  const [refreshing, busy] = useState(false);
  const [writeError, writeFailed] = useState("");
  const [saving, savePending] = useState(false);
  const [path, select] = useState("");
  const [tree, showTree] = useState(true);
  const [draft, edit] = useState<Draft>();
  const [mode, view] = useState<Mode>("source");
  const [saved, markSaved] = useState<string>();
  const layout = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const dirty = draft?.base !== draft?.value;
  const version = list?.version;
  const entry = list?.entries.find((e) => e.path === path);
  const stale = dirty && draft?.version !== version;
  const file = draft && (dirty || draft.version === version) ? draft : undefined;
  const load = useCallback(
    (name: string) => api.read(name, file?.version ?? ""),
    [api, file?.version],
  );

  useLayoutEffect(() => onStatus({ dirty, saving }), [onStatus, dirty, saving]);
  useEffect(() => {
    if (!dirty && !saving) return;
    function guard(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, saving]);

  const refresh = useCallback(async () => {
    if (saving) return;
    const key = ++generation.current;
    busy(true);
    fail("");
    try {
      const next = await api.list();
      if (key === generation.current)
        setList((prev) =>
          prev?.version === next.version && prev.running === next.running ? prev : next,
        );
    } catch (e) {
      if (key === generation.current) fail(explain(e));
    } finally {
      if (key === generation.current) busy(false);
    }
  }, [api, saving]);
  useEffect(() => {
    if (!revision || panel.minimized) return;
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      generation.current++;
    };
  }, [refresh, revision, panel.minimized]);

  useEffect(() => {
    if (error || !version || dirty || !entry?.text || file || !path) return;
    let valid = true;
    api
      .read(path, version)
      .then((value) => {
        if (valid) edit({ path, version, value, base: value });
      })
      .catch((e) => {
        if (valid) fail(explain(e));
      });
    return () => {
      valid = false;
    };
  }, [api, path, entry?.text, version, dirty, file, error]);

  function open(next: string) {
    if (saving || (next !== path && dirty && !confirm("放弃未保存的修改？"))) return;
    if (next !== path) {
      writeFailed("");
      select(next);
      edit(undefined);
      view("source");
      markSaved(undefined);
      fail("");
    }
    if ((layout.current?.clientWidth ?? 0) <= 520) showTree(false);
  }
  function reload() {
    if (dirty && !confirm("放弃草稿并加载最新版本？")) return;
    writeFailed("");
    edit(undefined);
    view("source");
    markSaved(undefined);
    void refresh();
  }
  async function save() {
    if (!file || !dirty || stale || saving || list?.running) return;
    generation.current++;
    savePending(true);
    writeFailed("");
    fail("");
    try {
      const next = await api.save(path, file.version, file.value);
      setList(next);
      edit({ ...file, base: file.value, version: next.version });
      markSaved(next.version);
      view("source");
    } catch (e) {
      writeFailed(explain(e));
    } finally {
      savePending(false);
    }
  }
  useEffect(() => {
    if (panel.minimized || !file) return;
    function shortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "s" &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        void save();
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  });
  const readonly = !!list?.running || saving || stale;
  return (
    <ArtifactPanel
      {...panel}
      title="工作区"
      controls={
        <>
          <span className="work-state" role="status">
            {saving
              ? "保存中…"
              : list?.running
                ? "运行中 · 只读"
                : dirty
                  ? "未保存"
                  : saved && saved === version
                    ? "已保存"
                    : refreshing
                      ? "同步中…"
                      : "/work"}
          </span>
          <button
            type="button"
            aria-label="刷新工作区"
            disabled={saving || refreshing}
            onClick={() => {
              void refresh();
            }}
          >
            <RefreshCw size={16} />
          </button>
        </>
      }
    >
      {writeError && dirty && !stale && (
        <div role="alert" className="artifact-hint">
          {writeError} 草稿已保留。
        </div>
      )}
      {error && (
        <div className="artifact-hint" role="alert">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              void refresh();
            }}
          >
            重试读取
          </button>
        </div>
      )}
      <div ref={layout} className="work-layout" data-open={tree} data-selected={!!path}>
        {list && list.entries.length > 0 && (
          <div className="work-sidebar">
            <div className="work-label">/work</div>
            <FileTree key={list.version} entries={list.entries} selected={path} onSelect={open} />
          </div>
        )}
        <div className="work-main">
          {path && (
            <div className="artifact-tools work-path">
              <button type="button" aria-label="切换目录" onClick={() => showTree(!tree)}>
                <PanelLeft size={16} />
              </button>
              <strong dir="auto" title={path}>
                {path}
              </strong>
              {entry && <small>{entry.bytes.toLocaleString()} B</small>}
              {dirty && file ? (
                <button
                  type="button"
                  aria-label="下载草稿"
                  title="下载草稿"
                  onClick={() => download(path, new Blob([file.value]))}
                >
                  <Download size={16} />
                </button>
              ) : (
                entry &&
                version && (
                  <button
                    type="button"
                    onClick={() =>
                      api
                        .download(path, version)
                        .then((blob) => download(path, blob))
                        .catch((e) => fail(explain(e)))
                    }
                    aria-label="下载文件"
                    title="下载文件"
                  >
                    <Download size={16} />
                  </button>
                )
              )}
            </div>
          )}
          {stale && (
            <div role="alert" className="artifact-hint">
              工作区已有新版本，草稿已保留。请先下载草稿，再
              <button type="button" onClick={reload}>
                重新加载
              </button>
              。
            </div>
          )}
          {file ? (
            <>
              <div className="artifact-tools work-tabs">
                <div className="artifact-switch">
                  <button
                    type="button"
                    aria-pressed={mode === "source"}
                    onClick={() => view("source")}
                  >
                    源码
                  </button>
                  {canPreview(path) && !stale && (
                    <button
                      type="button"
                      aria-pressed={mode === "preview"}
                      onClick={() => view("preview")}
                    >
                      预览
                    </button>
                  )}
                  {dirty && (
                    <button
                      type="button"
                      aria-pressed={mode === "diff"}
                      onClick={() => view("diff")}
                    >
                      差异
                    </button>
                  )}
                </div>
                <button type="button" disabled={readonly || !dirty} onClick={save}>
                  保存
                </button>
              </div>
              <div
                className="work-source"
                hidden={mode === "diff" || (mode === "preview" && !stale)}
              >
                <WorkspaceEditor
                  key={path + file.version}
                  source={file.value}
                  readOnly={readonly}
                  onChange={(value) => {
                    writeFailed("");
                    markSaved(undefined);
                    edit({ ...file, value });
                  }}
                />
              </div>
              {mode === "preview" && !stale && list && !panel.minimized && (
                <WorkspacePreview
                  key={file.version + path}
                  path={path}
                  content={file.value}
                  entries={list.entries}
                  load={load}
                />
              )}
              {mode === "diff" && (
                <WorkspaceEditor
                  key={path + file.version}
                  source={file.value}
                  original={file.base}
                  readOnly
                  onChange={() => {}}
                />
              )}
            </>
          ) : (
            <div className="work-empty">
              <FolderOpen size={26} />
              {!list
                ? error
                  ? "目录不可用"
                  : "正在读取目录…"
                : !path
                  ? list.entries.length
                    ? "选择文件查看内容"
                    : "工作区为空，Bash 写入 /work 后会自动显示。"
                  : !entry
                    ? "文件已移除"
                    : !entry.text
                      ? "二进制文件，请下载后查看。"
                      : error
                        ? "读取失败"
                        : "正在读取文件…"}
            </div>
          )}
        </div>
      </div>
    </ArtifactPanel>
  );
}
