import type { FileInfo } from "@navi/protocol/public";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { HighlightedCode } from "../../shared/code/HighlightedCode";
import { MarkdownDocument } from "../../shared/ui/Markdown";
import { ArtifactPanel, type PanelProps } from "./ArtifactPanel";
import { isMarkdown, readSource } from "./readSource";

export function DocumentViewer({
  file,
  href,
  ...panel
}: PanelProps & { file: FileInfo; href: string }) {
  const markdown = isMarkdown(file.name);
  const [source, setSource] = useState<string | null>();
  const [download, setDownload] = useState<string>();
  const [code, setCode] = useState(false);
  const [attempt, retry] = useState({ file, href });
  useEffect(() => {
    let url: string | undefined;
    const controller = new AbortController();
    readSource(attempt.file, attempt.href, controller.signal).then(
      (text) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
        setDownload(url);
        setSource(text);
      },
      () => {
        if (!controller.signal.aborted) setSource(null);
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt]);
  return (
    <ArtifactPanel
      {...panel}
      title={file.name}
      controls={
        <>
          {markdown && typeof source === "string" && (
            <button type="button" onClick={() => setCode(!code)}>
              {code ? "返回预览" : "源码"}
            </button>
          )}
          {download && (
            <a
              href={download}
              download={file.name}
              aria-label={`下载 ${file.name}`}
              title="下载原文件"
            >
              <Download size={17} />
            </a>
          )}
        </>
      }
    >
      {source === undefined ? (
        <p role="status">正在读取文件…</p>
      ) : source === null ? (
        <p role="alert">
          文件读取或校验失败，请确认文件使用 UTF-8 编码。
          <button
            type="button"
            onClick={() => {
              setSource(undefined);
              retry({ file, href });
            }}
          >
            重试
          </button>
        </p>
      ) : code || !markdown ? (
        <pre className="markdown-document">
          <HighlightedCode name={file.name} source={source} />
        </pre>
      ) : (
        <article className="markdown markdown-document" aria-label="Markdown 预览">
          <MarkdownDocument source={source} />
        </article>
      )}
    </ArtifactPanel>
  );
}
