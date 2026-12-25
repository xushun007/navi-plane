import { useEffect, useState } from "react";
import { MarkdownDocument } from "../../shared/ui/Markdown";
import { ArtifactPreview, StaticView } from "../artifacts/ArtifactPreview";
import { type PreviewInput, workspaceSource } from "./workspaceSource";

export { canPreview } from "./workspaceSource";

export function WorkspacePreview(props: PreviewInput) {
  const [attempt, retry] = useState(0);
  if (/\.(?:md|markdown)$/i.test(props.path))
    return (
      <article className="markdown markdown-document" aria-label="Markdown 预览">
        <MarkdownDocument source={props.content} />
      </article>
    );
  return <Page key={`${attempt}:${props.path}`} {...props} retry={() => retry(attempt + 1)} />;
}

type Result = { source: string } | { warning: string };

function Page({ path, content, entries, load, retry }: PreviewInput & { retry: () => void }) {
  const [result, setResult] = useState<Result>();
  const html = /\.html?$/i.test(path);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(undefined);
    workspaceSource({ path, content, entries, load }, signal).then(
      (source) => {
        if (!signal.aborted) setResult({ source });
      },
      (err) => {
        if (!signal.aborted)
          setResult({ warning: err instanceof Error ? err.message : "无法生成预览。" });
      },
    );
    return () => controller.abort();
  }, [path, content, entries, load]);
  if (!result) return <p role="status">正在生成预览…</p>;
  if ("warning" in result)
    return (
      <>
        <p className="artifact-hint" role="alert">
          {result.warning} {html && "当前仅显示入口文件的静态内容。"}
          <button type="button" onClick={retry}>
            重试
          </button>
        </p>
        {html && <StaticView source={content} />}
      </>
    );
  return <ArtifactPreview source={result.source} embedded={html ? "html" : "react"} />;
}
