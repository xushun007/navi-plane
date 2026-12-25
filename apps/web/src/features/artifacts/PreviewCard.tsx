import type { FileInfo } from "@navi/protocol/public";
import { CodeXml, Download, Eye, FileCode2 } from "lucide-react";
import type { WebProject } from "../projects/projectEntry";
import { useArtifactPanel } from "./ArtifactWorkspace";
import { isMarkdown } from "./readSource";
import "./artifact.css";

type Props = { file: FileInfo; href: string };

export function PreviewCard({
  file,
  href,
  size,
  project,
}: Props & { size: string; project?: WebProject }) {
  const { open } = useArtifactPanel();
  return (
    <div className="artifact-card">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => open(project ? { ...project, sourceFile: file.name } : { file, href })}
      >
        <FileCode2 size={23} />
        <span>
          <bdi>{file.name}</bdi>
          <small>
            {project
              ? file.name.split(".").at(-1)?.toUpperCase()
              : isMarkdown(file.name)
                ? "Markdown"
                : "HTML"}{" "}
            · {size}
          </small>
        </span>
        {project ? (
          <>
            <CodeXml size={16} />
            源码
          </>
        ) : (
          <>
            <Eye size={16} />
            预览
          </>
        )}
      </button>
      {project && /\.html$/i.test(file.name) && (
        <button
          type="button"
          aria-haspopup="dialog"
          className="html-original"
          title="单独预览与编辑 HTML"
          aria-label={`单独预览与编辑 ${file.name}`}
          onClick={() => open({ file, href })}
        >
          <Eye size={16} />
        </button>
      )}
      <a
        href={href}
        download={file.name}
        title={`下载原文件 ${file.name}`}
        aria-label={`下载 ${file.name}`}
      >
        <Download size={17} />
      </a>
    </div>
  );
}
