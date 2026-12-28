import type { WorkList } from "@navi/protocol/public";
import { Download, FolderOpen, PanelLeft, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { FileTree } from "./FileTree";
import { explain, workspaceFiles } from "./files";
import { ImportArtifact } from "./ImportArtifact";
import { WorkspaceCode } from "./WorkspaceCode";
import { WorkspaceDetails } from "./WorkspaceDetails";
import { canPreview, WorkspacePreview } from "./WorkspacePreview";
import "./workspace.css";

type Props = PanelProps & {
  id: string;
  revision: string;
};
type TextFile = { path: string; version: string; value: string };
type Mode = "source" | "preview";

function download(path: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = path.split("/").pop() ?? "download";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function WorkspacePanel({ id, revision, ...panel }: Props) {
  const api = useMemo(() => workspaceFiles(id), [id]);
  const [list, setList] = useState<WorkList>();
  const [error, fail] = useState("");
  const [refreshing, busy] = useState(false);
  const [path, select] = useState("");
  const [tree, showTree] = useState(true);
  const [loaded, setLoaded] = useState<TextFile>();
  const [mode, view] = useState<Mode>("source");
  const layout = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const version = list?.version;
  const entry = list?.entries.find((e) => e.path === path);
  const file = loaded && loaded.path === path && loaded.version === version ? loaded : undefined;
  const load = useCallback(
    (name: string) => api.read(name, file?.version ?? ""),
    [api, file?.version],
  );

  const refresh = useCallback(async () => {
    const key = ++generation.current;
    busy(true);
    fail("");
    try {
      const next = await api.list();
      if (key === generation.current)
        setList((prev) =>
          prev?.version === next.version ? { ...next, entries: prev.entries } : next,
        );
    } catch (e) {
      if (key === generation.current) fail(explain(e));
    } finally {
      if (key === generation.current) busy(false);
    }
  }, [api]);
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
    if (error || !version || !entry?.text || file || !path) return;
    let valid = true;
    api
      .read(path, version)
      .then((value) => {
        if (valid) setLoaded({ path, version, value });
      })
      .catch((e) => {
        if (valid) fail(explain(e));
      });
    return () => {
      valid = false;
    };
  }, [api, path, entry?.text, version, file, error]);

  function open(next: string) {
    if (next !== path) {
      select(next);
      setLoaded(undefined);
      view("source");
      fail("");
    }
    if ((layout.current?.clientWidth ?? 0) <= 520) showTree(false);
  }
  return (
    <ArtifactPanel
      {...panel}
      title="工作区"
      controls={
        <>
          <span className="work-state" role="status">
            {list?.running ? "运行中 · 只读" : refreshing ? "同步中…" : "/work · 只读"}
          </span>
          <button
            type="button"
            aria-label="刷新工作区"
            disabled={refreshing}
            onClick={() => {
              void refresh();
            }}
          >
            <RefreshCw size={16} />
          </button>
        </>
      }
    >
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
      {list && (
        <ImportArtifact
          sessionId={id}
          list={list}
          imported={async (name) => {
            await refresh();
            open(name);
          }}
        />
      )}
      {list && (
        <WorkspaceDetails
          key={list.workspace?.id}
          list={list}
          refresh={refresh}
          changed={(workspace) => {
            generation.current++;
            busy(false);
            setList((prev) => prev && { ...prev, workspace });
          }}
        />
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
              {entry && version && (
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
              )}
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
                  {canPreview(path) && (
                    <button
                      type="button"
                      aria-pressed={mode === "preview"}
                      onClick={() => view("preview")}
                    >
                      预览
                    </button>
                  )}
                </div>
              </div>
              {mode === "source" && (
                <WorkspaceCode key={path + file.version} path={path} source={file.value} />
              )}
              {mode === "preview" && list && !panel.minimized && (
                <WorkspacePreview
                  key={file.version + path}
                  path={path}
                  content={file.value}
                  entries={list.entries}
                  load={load}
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
                    : "工作区为空。可导入历史产物，或让 Agent 将源码写入 /work。"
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
