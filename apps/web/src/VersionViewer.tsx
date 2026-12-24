import { type FileInfo, htmlEdit, htmlVersions } from "@navi/protocol";
import { Download, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArtifactPreview } from "./ArtifactPreview";
import "./versions.css";

type Props = { file: FileInfo; href: string; close: () => void };
const network = { redirect: "error", mode: "same-origin", cache: "no-store" } as const;

async function readSource(file: FileInfo, href: string, signal: AbortSignal) {
  const response = await fetch(href, {
    ...network,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new Error("File unavailable");
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== file.sha256) throw new Error("File integrity check failed");
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function VersionViewer({ file, href, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<FileInfo[]>();
  const [offline, setOffline] = useState(false);
  const [index, setIndex] = useState(0);
  const [source, setSource] = useState<string | null>();
  const [draft, setDraft] = useState<string>();
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ files: FileInfo[]; text: string }>();
  const [error, setError] = useState("");
  const selected = history?.[index] ?? file;
  const latest = history?.at(-1);
  const url = href.slice(0, href.lastIndexOf("/") + 1) + selected.id;
  const dirty = draft !== undefined && draft !== source;
  const path = `${href}/versions`;
  const past = selected.id !== latest?.id;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (history) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    async function load() {
      const res = await fetch(path, { ...network, signal });
      if (!res.ok) throw new Error("History unavailable");
      const list = htmlVersions.parse(await res.json());
      if (list[0]?.id !== file.id || list[0].sha256 !== file.sha256)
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
  }, [history, path, file]);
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

  function leave() {
    if (saving || (dirty && !window.confirm("放弃未保存的修改？"))) return false;
    setConflict(undefined);
    setDraft(undefined);
    setPreview(false);
    setError("");
    return true;
  }
  async function save(content: string) {
    if (!latest || saving) return;
    const edit = htmlEdit.safeParse({ baseId: latest.id, content });
    if (!edit.success) {
      setError("内容不能为空，且不能超过 128000 个字符。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await fetch(path, {
        ...network,
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit.data),
      });
      if (response.status === 409) {
        setError("已有更新版本。正在读取最新源码…");
        setPreview(false);
        const signal = AbortSignal.timeout(15000);
        const refreshed = await fetch(path, { ...network, signal });
        if (!refreshed.ok) throw new Error("History unavailable");
        const files = htmlVersions.parse(await refreshed.json());
        const current = files.at(-1);
        if (!current || files[0]?.id !== file.id) throw new Error("Missing latest version");
        const text = await readSource(
          current,
          href.slice(0, href.lastIndexOf("/") + 1) + current.id,
          signal,
        );
        setConflict({ files, text });
        setError("已有更新版本。请对照最新源码修改草稿，再保存为新版。");
        setDraft(content);
        return;
      }
      if (!response.ok) throw new Error("Save failed");
      const list = htmlVersions.parse(await response.json());
      setHistory(list);
      setIndex(list.length - 1);
      setSource(undefined);
      setConflict(undefined);
      setDraft(undefined);
      setPreview(false);
    } catch {
      setError("无法确认保存结果，请重试。相同内容不会重复保存。");
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="artifact-dialog"
      aria-label={file.name}
      onCancel={(event) => {
        event.preventDefault();
        if (leave()) close();
      }}
    >
      <div className="artifact-tools">
        <strong title={file.name}>{file.name}</strong>
        {history && !offline && (
          <select
            aria-label="文件版本"
            disabled={saving}
            value={index}
            onChange={(event) => {
              if (leave()) {
                setIndex(Number(event.target.value));
                setSource(undefined);
              }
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
        {typeof source === "string" && !offline && draft === undefined && (
          <>
            {past && (
              <button type="button" disabled={saving} onClick={() => save(source)}>
                恢复为新版
              </button>
            )}
            <button type="button" disabled={saving} onClick={() => setDraft(source)}>
              编辑
            </button>
          </>
        )}
        <a
          href={url}
          download={file.name}
          aria-label={index ? "下载此版本" : "下载原文件"}
          title="下载已保存版本"
        >
          <Download size={18} />
        </a>
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            if (leave()) close();
          }}
          aria-label="关闭预览"
          title="关闭预览"
        >
          <X size={19} />
        </button>
      </div>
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
      {error && (
        <div className="artifact-hint" role="alert">
          {error}
        </div>
      )}
      {conflict && (
        <div className="conflict-source">
          <label>
            最新源码 · v{conflict.files.length}
            <textarea readOnly value={conflict.text} />
          </label>
          <button
            type="button"
            onClick={() => {
              setHistory(conflict.files);
              setIndex(conflict.files.length - 1);
              setSource(conflict.text);
              setConflict(undefined);
              setError("");
            }}
          >
            已对照，保留草稿
          </button>
        </div>
      )}
      {draft !== undefined && (
        <div className="revision-actions">
          <span>{draft.length} / 128000</span>
          <button type="button" disabled={saving} onClick={() => leave()}>
            取消
          </button>
          <button type="button" onClick={() => setPreview(!preview)}>
            {preview ? "继续编辑" : "预览草稿"}
          </button>
          <button
            type="button"
            disabled={saving || !!conflict || (!dirty && !past)}
            onClick={() => save(draft)}
          >
            {saving ? "保存中…" : "保存为新版"}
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
      ) : draft !== undefined && !preview ? (
        <textarea
          className="revision-editor"
          aria-label="编辑 HTML 源码"
          value={draft}
          readOnly={saving}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      ) : (
        <ArtifactPreview key={selected.id} source={draft ?? source} />
      )}
    </dialog>,
    document.body,
  );
}
