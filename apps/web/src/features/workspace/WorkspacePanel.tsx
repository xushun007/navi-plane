import type { WorkList } from "@navi/protocol/public";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { FileTree } from "./FileTree";
import { explain, workspaceFiles } from "./files";
import { ImportArtifact } from "./ImportArtifact";
import { UploadFile } from "./UploadFile";
import { WorkspaceDetails } from "./WorkspaceDetails";
import "./workspace.css";

type Props = PanelProps & {
  id: string;
  revision: string;
};
export default function WorkspacePanel({ id, revision, ...panel }: Props) {
  const [volume, setVolume] = useState(false);
  const api = useMemo(() => workspaceFiles(id, volume), [id, volume]);
  const [list, setList] = useState<WorkList>();
  const [error, fail] = useState("");
  const [refreshing, busy] = useState(false);
  const generation = useRef(0);
  const direct = list?.workspace?.workRoot === "volume";
  const inactive = !!list?.workspace?.sessionId && list.workspace.sessionId !== id;
  const mounted = list?.volumeState === "mounted";
  const refresh = useCallback(async () => {
    const key = ++generation.current;
    busy(true);
    fail("");
    try {
      const next = await api.list();
      if (key === generation.current)
        setList((prev) =>
          prev?.version === next.version && prev.volumeState === next.volumeState
            ? { ...next, entries: prev.entries }
            : next,
        );
    } catch (e) {
      if (key === generation.current) {
        setList((prev) => (volume || prev?.volumeState ? undefined : prev));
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

  function switchRoot(next: boolean) {
    if (volume === next) return;
    generation.current++;
    setVolume(next);
    setList(undefined);
    fail("");
  }
  return (
    <ArtifactPanel
      {...panel}
      title="工作区"
      closeLabel="关闭工作区"
      minimizeLabel="收起工作区"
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
      {!volume && !inactive && list && (!direct || list.volumeState === "live") && (
        <>
          <UploadFile sessionId={id} list={list} imported={refresh} />
          <ImportArtifact sessionId={id} list={list} imported={refresh} />
        </>
      )}
      {!volume && list && (
        <WorkspaceDetails
          key={list.workspace?.id}
          resumeSession={inactive ? id : undefined}
          list={list}
          refresh={refresh}
          changed={(workspace) => {
            generation.current++;
            busy(false);
            setList((prev) => prev && { ...prev, workspace });
          }}
        />
      )}
      {list?.entries.length ? (
        <FileTree key={list.version} entries={list.entries} />
      ) : (
        !error &&
        !(
          direct &&
          !mounted &&
          list?.volumeState !== "live" &&
          list?.volumeState !== "snapshot"
        ) && (
          <div className="work-empty">
            {!list ? "正在读取目录…" : volume ? "持久卷没有可显示的文件。" : "工作区为空。"}
          </div>
        )
      )}
    </ArtifactPanel>
  );
}
