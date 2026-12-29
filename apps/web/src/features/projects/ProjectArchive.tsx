import { Download, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { archiveUrl } from "./archive";

type Files = Record<string, string>;

// While a draft changes, never offer the previous archive as the current download.
export default function ProjectArchive({
  files,
  filename = "project.zip",
  label = "下载项目 ZIP",
}: {
  files: Files;
  filename?: string;
  label?: string;
}) {
  const [archive, setArchive] = useState<{ files: Files; url?: string }>();
  useEffect(() => {
    let url: string | undefined;
    const timer = setTimeout(() => {
      try {
        url = archiveUrl(files);
        setArchive({ files, url });
      } catch {
        setArchive({ files });
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [files]);
  if (archive?.files !== files)
    return <LoaderCircle className="spin" size={16} aria-label="正在打包项目" />;
  if (!archive.url) return <span role="alert">项目打包失败。</span>;
  return (
    <a href={archive.url} download={filename} title={label} aria-label={label}>
      <Download size={17} />
    </a>
  );
}
