import { type FileInfo, htmlVersions } from "@navi/protocol/public";
import { Download, LoaderCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { ArtifactPanel, type PanelProps } from "./ArtifactPanel";
import { ArtifactPreview } from "./ArtifactPreview";
import type { ArtifactSelection } from "./ArtifactWorkspace";
import { network, readSource } from "./readSource";
import "./versions.css";

type Props = PanelProps & {
  file: FileInfo;
  href: string;
  select: (value: ArtifactSelection | null) => void;
};
export function VersionViewer({ file, href, select, ...panel }: Props) {
  const [history, setHistory] = useState<FileInfo[]>();
  const [offline, setOffline] = useState(false);
  const [index, setIndex] = useState(0);
  const [source, setSource] = useState<string | null>();
  const selected = history?.[index] ?? file;
  const latest = history?.at(-1);
  const url = href.slice(0, href.lastIndexOf("/") + 1) + selected.id;
  const fileId = file.originalId ?? file.id;
  const path = `${href.slice(0, href.lastIndexOf("/") + 1)}${fileId}/versions`;
  const past = selected.id !== latest?.id;

  useLayoutEffect(() => {
    select(
      typeof source === "string" && !offline
        ? {
            file: selected,
            fileId,
            baseId: selected.id,
            href: url,
            version: index + 1,
            latest: !past,
          }
        : null,
    );
  }, [select, source, offline, selected, fileId, url, index, past]);
  useEffect(() => {
    if (history) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    async function load() {
      const res = await fetch(path, { ...network, signal });
      if (!res.ok) throw new Error("History unavailable");
      const list = htmlVersions.parse(await res.json());
      if (
        list[0]?.id !== fileId ||
        list.find((item) => item.id === file.id)?.sha256 !== file.sha256
      )
        throw new Error("Invalid original");
      if (!controller.signal.aborted) {
        setHistory(list);
        setIndex(list.length - 1);
      }
    }
    load().catch(() => {
      if (controller.signal.aborted) return;
      setOffline(true);
      setHistory([file]);
    });
    return () => controller.abort();
  }, [history, path, file, fileId]);
  useEffect(() => {
    if (!history || source !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    readSource(selected, url, signal).then(
      (value) => {
        if (!signal.aborted) setSource(value);
      },
      () => {
        if (!signal.aborted) setSource(null);
      },
    );
    return () => controller.abort();
  }, [history, selected, url, source]);

  return (
    <ArtifactPanel
      {...panel}
      title={file.name}
      controls={
        <>
          {history && !offline && (
            <select
              aria-label="文件版本"
              value={index}
              onChange={(event) => {
                setIndex(Number(event.target.value));
                setSource(undefined);
              }}
            >
              {history.map((item, i) => (
                <option key={item.id} value={i}>
                  v{i + 1}
                  {i === 0 ? " · 原始" : i === history.length - 1 ? " · 最新" : ""}
                </option>
              ))}
            </select>
          )}
          <a
            href={url}
            download={file.name}
            aria-label={index ? "下载此版本" : "下载原文件"}
            title="下载已保存版本"
          >
            <Download size={18} />
          </a>
        </>
      }
    >
      {offline && (
        <div className="artifact-hint">
          版本记录不可用，当前仅显示原文件。
          <button
            type="button"
            onClick={() => {
              setOffline(false);
              setSource(undefined);
              setHistory(undefined);
            }}
          >
            重新加载
          </button>
        </div>
      )}
      {source === undefined ? (
        <p role="status">
          <LoaderCircle className="spin" size={16} /> 正在读取文件…
        </p>
      ) : source === null ? (
        <p role="alert">
          无法读取或验证文件。
          <button type="button" onClick={() => setSource(undefined)}>
            重试
          </button>
        </p>
      ) : panel.minimized ? null : (
        <ArtifactPreview key={selected.id} source={source} />
      )}
    </ArtifactPanel>
  );
}
