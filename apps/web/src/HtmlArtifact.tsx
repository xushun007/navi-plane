import type { FileInfo } from "@navi/protocol";
import { Code2, Download, Eye, FileCode2, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { staticPreview } from "./staticPreview";
import "./artifact.css";

type Props = { file: FileInfo; href: string };
type Content = { source: string; preview?: ReturnType<typeof staticPreview> };

async function readArtifact({ file, href }: Props, signal: AbortSignal): Promise<Content> {
  const response = await fetch(href, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: "error",
    mode: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("File unavailable");
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== file.sha256) throw new Error("File integrity check failed");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  try {
    const { staticPreview } = await import("./staticPreview");
    return { source, preview: staticPreview(source) };
  } catch {
    return { source };
  }
}

function Preview({ preview }: Pick<Content, "preview">) {
  if (!preview) return <p role="alert">无法生成静态预览，请查看源码或下载原文件。</p>;
  return (
    <>
      <div className="artifact-hint">
        {!preview.visible ? "未检测到静态文本或图片，预览可能为空。 " : ""}
        {preview.dynamic ? "此文件包含脚本或 Canvas，动态内容无法预览。 " : ""}
        静态预览已禁用脚本、外部资源和链接。下载后请先检查源码。
      </div>
      <iframe title="HTML 静态预览" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} />
    </>
  );
}

function Viewer({ file, href, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(false);
  const [content, setContent] = useState<Content | "error">();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (content) return;
    const controller = new AbortController();
    const { signal } = controller;
    readArtifact({ file, href }, signal).then(
      (result) => {
        if (!signal.aborted) setContent(result);
      },
      () => {
        if (!signal.aborted) setContent("error");
      },
    );
    return () => controller.abort();
  }, [file, href, content]);
  return createPortal(
    <dialog ref={dialog} className="artifact-dialog" aria-label={file.name} onCancel={close}>
      <div className="artifact-tools">
        <strong title={file.name}>{file.name}</strong>
        <div className="artifact-switch">
          <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>
            <Eye size={16} />
            预览
          </button>
          <button type="button" aria-pressed={source} onClick={() => setSource(true)}>
            <Code2 size={16} />
            源码
          </button>
        </div>
        <a href={href} download={file.name} aria-label="下载原文件" title="下载原文件">
          <Download size={18} />
        </a>
        <button type="button" onClick={close} aria-label="关闭预览" title="关闭预览">
          <X size={19} />
        </button>
      </div>
      {!content ? (
        <p role="status">
          <LoaderCircle className="spin" size={16} /> 正在读取文件…
        </p>
      ) : content === "error" ? (
        <p role="alert">
          无法读取或验证文件。
          <button
            type="button"
            onClick={() => {
              setContent(undefined);
            }}
          >
            重试
          </button>
        </p>
      ) : source ? (
        <pre>
          <code>{content.source}</code>
        </pre>
      ) : (
        <Preview preview={content.preview} />
      )}
    </dialog>,
    document.body,
  );
}

export function HtmlArtifact({ file, href, size }: Props & { size: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="artifact-card">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <FileCode2 size={23} />
        <span>
          <bdi>{file.name}</bdi>
          <small>HTML · {size}</small>
        </span>
        <Eye size={16} />
        预览
      </button>
      <a
        href={href}
        download={file.name}
        title={`下载 ${file.name}`}
        aria-label={`下载 ${file.name}`}
      >
        <Download size={17} />
      </a>
      {open && <Viewer file={file} href={href} close={() => setOpen(false)} />}
    </div>
  );
}
