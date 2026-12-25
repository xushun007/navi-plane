import {
  type AttachmentAdapter,
  AttachmentPrimitive,
  ComposerPrimitive,
} from "@assistant-ui/react";
import { extensions, fileError, type Run, type Step, type Upload } from "@navi/protocol/public";
import { Check, CircleAlert, Download, FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PreviewCard } from "../artifacts/PreviewCard";
import { isMarkdown } from "../artifacts/readSource";
import { ProjectProposal } from "../projects/ProjectProposal";
import { ProjectCard } from "../projects/ProjectViewer";
import { webProject } from "../projects/projectEntry";
import { toolLabels } from "../runs/RunProgress";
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
                  {error || size(attachment.file?.size ?? 0)}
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

export function Files({ run, kind }: { run: Run; kind: "input" | "output" }) {
  const files = run.files.filter((file) => file.kind === kind);
  if (!files.length) return null;
  if (kind === "output" && run.artifact?.projectVersion)
    return <ProjectProposal run={run} files={files} reference={run.artifact} />;
  const document = webProject(files, run.sessionId);
  return (
    <div className="files">
      {document && <ProjectCard document={document} />}
      {files.map((file) => {
        const href = `/v1/sessions/${run.sessionId}/files/${file.id}`;
        const project = document?.project.includes(file) ? document : undefined;
        if (project || isMarkdown(file.name) || (kind === "output" && /\.html$/i.test(file.name)))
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
              <small>
                {kind === "output" ? "生成文件" : "附件"} · {size(file.bytes)}
              </small>
            </div>
            <Download size={16} />
          </a>
        );
      })}
    </div>
  );
}
const failures = {
  turn_limit: "已达到本轮模型调用次数上限。已保留执行记录。",
  event_too_large: "单条响应事件超过传输上限，已保留此前的内容。请尝试分段生成。",
  idle_timeout: "长时间未收到新的生成内容，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  total_timeout: "本轮已达到配置的执行时限，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  parse: "无法解析附件，请检查格式、加密状态及可提取的文字。",
  limit: "文件超出解析限制，请拆分后重试。",
  unavailable: "没有可用的执行实例，请检查服务和模型配置。",
  model: "模型请求失败，请检查模型配置及附件支持情况。",
};
function stepLabel(step: Step, status: Run["status"]) {
  if (step.status === "failed") return "失败";
  if (step.status === "running") return status === "RUNNING" ? "处理中" : "已中断";
  if (step.tool === "save" && status !== "SUCCEEDED")
    return status === "RUNNING" ? "已暂存" : "未发布";
  return step.characters != null ? `${step.characters.toLocaleString()} 字符` : "已完成";
}

export function Steps({ run }: { run: Run }) {
  const busy = run.status === "RUNNING";
  return (
    <>
      {run.steps.length > 0 && (
        <details
          className="steps"
          key={busy ? "active" : "done"}
          open={busy || run.steps.some((step) => step.tool === "bash")}
        >
          <summary>
            {busy && run.steps.some((step) => step.status === "running") ? "执行中" : "执行过程"} ·{" "}
            {run.steps.length} 步
          </summary>
          {run.steps.map((step) => {
            const active = step.status === "running" && busy;
            const success = step.status === "success";
            if (step.tool === "bash")
              return (
                <details className="bash-step" key={step.id} open={active || !success}>
                  <summary>
                    <span>
                      {active
                        ? "执行中"
                        : success
                          ? "已完成"
                          : step.status === "failed"
                            ? "失败"
                            : "已中断"}
                    </span>
                    <code>{step.command ? `$ ${step.command}` : "Bash · 未记录命令"}</code>
                    {step.exitCode != null && <small>退出码 {step.exitCode}</small>}
                  </summary>
                  {step.stdout && <pre title="标准输出">{step.stdout}</pre>}
                  {step.stderr && <pre title="标准错误">{step.stderr}</pre>}
                  {!step.stdout && !step.stderr && (
                    <small>
                      {active ? "等待命令结束…" : step.exitCode != null ? "无输出" : "未记录输出"}
                    </small>
                  )}
                </details>
              );
            return (
              <div key={step.id}>
                {active ? (
                  <LoaderCircle size={14} className="spin" />
                ) : success ? (
                  <Check size={14} />
                ) : (
                  <CircleAlert size={14} />
                )}
                <span>
                  {toolLabels[step.tool]} {step.name}
                </span>
                <small>{stepLabel(step, run.status)}</small>
              </div>
            );
          })}
        </details>
      )}
      {run.failure && (
        <p role="alert">
          {Object.entries(failures).find(([key]) => key === run.failure)?.[1] ?? "执行失败"}
        </p>
      )}
    </>
  );
}
