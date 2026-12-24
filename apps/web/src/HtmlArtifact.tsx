import type { FileInfo } from "@navi/protocol";
import { Download, Eye, FileCode2, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArtifactPreview } from "./ArtifactPreview";
import "./artifact.css";

type Props = { file: FileInfo; href: string };
type Content = { source: string };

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
  return { source };
}

function Viewer({ file, href, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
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
      ) : (
        <ArtifactPreview source={content.source} />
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
