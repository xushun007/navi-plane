import {
  type AttachmentAdapter,
  AttachmentPrimitive,
  ComposerPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { extensions, type FileInfo, fileError, type Run, type Upload } from "@navi/protocol/public";
import { Download, FileText, Paperclip, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PreviewCard } from "../artifacts/PreviewCard";
import { isSourceFile } from "../artifacts/readSource";

import { ProjectProposal } from "../projects/ProjectProposal";
import { ProjectCard } from "../projects/ProjectViewer";
import { webProject } from "../projects/projectEntry";
import "./files.css";

export const attachments: AttachmentAdapter = {
  accept: extensions.map((ext) => `.${ext}`).join(","),
  async add({ file }) {
    const error = fileError(file.name, file.size);
    return {
      id: crypto.randomUUID(),
      type: "file",
      name: file.name,
      file,
      contentType: file.type,
      status: error
        ? { type: "incomplete", reason: "error", message: error }
        : { type: "requires-action", reason: "composer-send" },
    };
  },
  async remove() {},
  async send(item) {
    return { ...item, status: { type: "complete" }, content: [] };
  },
};
export async function encode(file: File): Promise<Upload> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("附件读取失败"));
    reader.readAsDataURL(file);
  });
  return { name: file.name, data };
}
function size(bytes: number) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.ceil(bytes / 1024)} KB`
      : `${bytes} B`;
}
function Icon({ file }: { file?: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type) || fileError(file.name, file.size))
      return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <img src={url} alt="" /> : <FileText size={19} />;
}
export function FilePicker() {
  return (
    <ComposerPrimitive.AddAttachment
      multiple
      aria-label="添加附件"
      title="添加附件 · 单个最多 5 MB，最多 5 个"
    >
      <Paperclip size={18} />
    </ComposerPrimitive.AddAttachment>
  );
}
export function PendingFiles() {
  return (
    <div className="files pending-files">
      <ComposerPrimitive.Attachments>
        {({ attachment }) => {
          const error = attachment.status.type === "incomplete" ? attachment.status.message : null;
          return (
            <AttachmentPrimitive.Root className="file" title={attachment.name}>
              <Icon file={attachment.file} />
              <div>
                <span>{attachment.name}</span>
                <small role={error ? "alert" : undefined}>
                  {error || (attachment.file ? size(attachment.file.size) : "历史附件")}
                </small>
              </div>
              <AttachmentPrimitive.Remove aria-label={`移除 ${attachment.name}`}>
                <X size={15} />
              </AttachmentPrimitive.Remove>
            </AttachmentPrimitive.Root>
          );
        }}
      </ComposerPrimitive.Attachments>
    </div>
  );
}

function SessionAttachment({ file, href }: { file: FileInfo; href: string }) {
  const { id, name, bytes } = file;
  const aui = useAui();
  const disabled = useAuiState(
    (s) =>
      s.thread.isRunning ||
      s.thread.isDisabled ||
      s.thread.composer.attachments.some((item) => item.name === name),
  );
  return (
    <div className="session-input">
      {isSourceFile(name) ? (
        <PreviewCard file={file} href={href} size={size(bytes)} />
      ) : (
        <a className="file" href={href} download={name} title={`下载 ${name}`}>
          <FileText size={19} />
          <div>
            <span>{name}</span>
            <small>附件 · {size(bytes)}</small>
          </div>
          <Download size={16} />
        </a>
      )}
      <button
        type="button"
        disabled={disabled}
        aria-label={`再次引用 ${name}`}
        onClick={() => void aui.thread().composer().addAttachment({ id, name, content: [] })}
      >
        再次引用
      </button>
    </div>
  );
}

export function Files({ run, kind }: { run: Run; kind: "input" | "output" }) {
  const files = run.files.filter((file) => file.kind === kind);
  if (!files.length) return null;
  if (kind === "input")
    return (
      <div className="files">
        {files.map((file) => (
          <SessionAttachment
            key={file.id}
            file={file}
            href={`/v1/sessions/${run.sessionId}/files/${file.id}`}
          />
        ))}
      </div>
    );
  if (run.artifact?.projectVersion)
    return <ProjectProposal run={run} files={files} reference={run.artifact} />;
  const document = webProject(files, run.sessionId);
  return (
    <div className="files">
      {document && <ProjectCard document={document} />}
      {files.map((file) => {
        const href = `/v1/sessions/${run.sessionId}/files/${file.id}`;
        const project = document?.project.includes(file) ? document : undefined;
        if (project || isSourceFile(file.name))
          return (
            <PreviewCard
              project={project}
              key={file.id}
              file={file}
              href={href}
              size={size(file.bytes)}
            />
          );
        return (
          <a
            key={file.id}
            className="file"
            href={href}
            download={file.name}
            title={`下载 ${file.name}`}
          >
            <FileText size={19} />
            <div>
              <span>{file.name}</span>
              <small>生成文件 · {size(file.bytes)}</small>
            </div>
            <Download size={16} />
          </a>
        );
      })}
    </div>
  );
}
