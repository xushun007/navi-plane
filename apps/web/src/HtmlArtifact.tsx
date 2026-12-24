import type { FileInfo } from "@navi/protocol";
import { Download, Eye, FileCode2 } from "lucide-react";
import { useState } from "react";
import { VersionViewer } from "./VersionViewer";
import "./artifact.css";

type Props = { file: FileInfo; href: string };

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
        title={`下载原文件 ${file.name}`}
        aria-label={`下载 ${file.name}`}
      >
        <Download size={17} />
      </a>
      {open && <VersionViewer file={file} href={href} close={() => setOpen(false)} />}
    </div>
  );
}
