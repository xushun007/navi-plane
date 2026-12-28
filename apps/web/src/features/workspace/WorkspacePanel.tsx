import type { WorkList } from "@navi/protocol/public";
import { Download, FolderOpen, PanelLeft, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { FileTree } from "./FileTree";
import { explain, workspaceFiles } from "./files";
import { ImportArtifact } from "./ImportArtifact";
import { PublishedFiles } from "./PublishedFiles";
import { UploadFile } from "./UploadFile";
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
  const [volume, setVolume] = useState(false);
  const api = useMemo(() => workspaceFiles(id, volume), [id, volume]);
  const [list, setList] = useState<WorkList>();
  const [error, fail] = useState("");
  const [refreshing, busy] = useState(false);
  const [path, select] = useState("");
  const [tree, showTree] = useState(true);
  const [loaded, setLoaded] = useState<TextFile>();
  const [mode, view] = useState<Mode>("source");
  const layout = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const direct = list?.workspace?.workRoot === "volume";
  const mounted = list?.volumeState === "mounted";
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
      if (
        key === generation.current &&
        (next.volumeState === "offline" || next.volumeState === "unavailable")
      ) {
        setLoaded(undefined);
        select("");
        view("source");
        showTree(true);
      }
      if (key === generation.current)
        setList((prev) =>
          prev?.version === next.version && prev.volumeState === next.volumeState
            ? { ...next, entries: prev.entries }
            : next,
        );
    } catch (e) {
      if (key === generation.current) {
        setList((prev) => (volume || prev?.volumeState ? undefined : prev));
        setLoaded(undefined);
        fail(explain(e));
      }
    } finally {
      if (key === generation.current) busy(false);
    }
  }, [api, volume]);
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

  function switchRoot(next: boolean) {
    if (volume === next) return;
    generation.current++;
    setVolume(next);
    setList(undefined);
    setLoaded(undefined);
    showTree(true);
    select("");
    view("source");
    fail("");
  }
  async function imported(name: string) {
    await refresh();
    open(name);
  }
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
            {list?.running
              ? "运行中 · 只读"
              : refreshing
                ? "同步中…"
                : volume
                  ? "/mnt/data · 只读"
                  : "/work · 只读"}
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
      {(volume || (!direct && list?.workspace?.storage === "agenticfs")) && (
        <div className="artifact-tools work-roots">
          <div className="artifact-switch">
            <button type="button" aria-pressed={!volume} onClick={() => switchRoot(false)}>
              工作文件
            </button>
            <button type="button" aria-pressed={volume} onClick={() => switchRoot(true)}>
              持久卷
            </button>
          </div>
          <small>{volume ? "/mnt/data · 实时读取" : "/work · 已保存的检查点"}</small>
        </div>
      )}
      {mounted && (
        <div className="artifact-hint" role="status">
          正在通过独立挂载只读浏览 AgenticFS。
        </div>
      )}
      {direct && !mounted && list?.volumeState !== "live" && (
        <div className="artifact-hint" role="status">
          {list?.volumeState === "snapshot"
            ? "沙箱已离线。当前显示手动保存的只读副本，可能不是最新内容。"
            : list?.volumeState === "unavailable"
              ? "无法连接持久卷，请检查只读挂载后刷新。"
              : "沙箱已离线，当前没有独立的只读挂载或离线副本。"}
        </div>
      )}
      {!!list?.skipped && (
        <div className="artifact-hint">
          已略过 {list.skipped} 项链接、特殊文件或超过 2 MiB 的文件。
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
      {!volume && list && (!direct || list.volumeState === "live") && (
        <>
          <UploadFile sessionId={id} list={list} imported={imported} />
          <ImportArtifact sessionId={id} list={list} imported={imported} />
        </>
      )}
      {!volume && list && (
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
            <div className="work-label">{volume ? "/mnt/data" : "/work"}</div>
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
              {!list ? (
                error ? (
                  "目录不可用"
                ) : (
                  "正在读取目录…"
                )
              ) : !path ? (
                direct &&
                !mounted &&
                list.volumeState !== "live" &&
                list.volumeState !== "snapshot" ? (
                  <PublishedFiles id={id} key={revision} />
                ) : list.entries.length ? (
                  "选择文件查看内容"
                ) : volume ? (
                  "持久卷没有可显示的文件。"
                ) : direct ? (
                  "工作区为空。保存到 /work 的文件会直接保留。"
                ) : list.workspace?.storage === "agenticfs" ? (
                  "尚无工作文件。切换到「持久卷」查看 Git 项目。"
                ) : list.workspace ? (
                  "工作区为空。此会话未配置持久卷，请将工作文件保存到 /work。"
                ) : (
                  "工作区为空。可导入历史产物，或让 Agent 将源码写入 /work。"
                )
              ) : !entry ? (
                "文件已移除"
              ) : !entry.text ? (
                "二进制文件，请下载后查看。"
              ) : error ? (
                "读取失败"
              ) : (
                "正在读取文件…"
              )}
            </div>
          )}
        </div>
      </div>
    </ArtifactPanel>
  );
}
