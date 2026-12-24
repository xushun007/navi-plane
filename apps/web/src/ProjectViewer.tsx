import type { FileInfo } from "@navi/protocol";
import { Download, FolderCode, LoaderCircle } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { ArtifactPanel, type PanelProps } from "./ArtifactPanel";
import { ArtifactPreview } from "./ArtifactPreview";
import { useArtifactPanel } from "./ArtifactWorkspace";
import { readSource } from "./readSource";
import "./project.css";

const SourceTabs = lazy(async () => ({
  default: (await import("./SandpackProject")).SandpackProject,
}));
type Sources = Record<string, string>;
type Project = { file: FileInfo; href: string; project: FileInfo[] };
type Loaded = { files: Sources; archive: string; source?: string; warning?: string };

export function ProjectCard({ files, sessionId }: { files: FileInfo[]; sessionId: string }) {
  const { open } = useArtifactPanel();
  const project = files.filter(
    (f) => f.kind === "output" && /\.(html|css|js|jsx|tsx|ts|mjs|json)$/i.test(f.name),
  );
  const react = project.find((f) => /^main\.[jt]sx$/.test(f.name));
  const entry =
    react ??
    project.find((f) => /^index\.html$/i.test(f.name)) ??
    project.find((f) => /\.html$/i.test(f.name));
  if (!entry || (!react && !project.some((f) => /\.(css|m?js)$/i.test(f.name)))) return null;
  return (
    <button
      type="button"
      className="project-card"
      aria-haspopup="dialog"
      onClick={() =>
        open({ file: entry, href: `/v1/sessions/${sessionId}/files/${entry.id}`, project })
      }
    >
      <FolderCode size={22} />
      <span>
        <strong>{react ? "React" : "网页"}项目</strong>
        <small>{project.length} 个文件 · 本轮快照</small>
      </span>
      预览项目
    </button>
  );
}

async function loadProject({ file, href, project }: Project, signal: AbortSignal): Promise<Loaded> {
  const base = href.slice(0, href.lastIndexOf("/") + 1);
  const entries = await Promise.all(
    project.map(async (f) => [f.name, await readSource(f, base + f.id, signal)] as const),
  );
  const files = Object.fromEntries(entries);
  if (Object.keys(files).length !== entries.length) throw new Error("Duplicate file");
  const { zipSync, strToU8 } = await import("fflate");
  const zip = zipSync(Object.fromEntries(entries.map(([name, text]) => [name, strToU8(text)])), {
    level: 1,
  });
  let source: string | undefined;
  let warning: string | undefined;
  try {
    if (/\.html$/i.test(file.name))
      source = (await import("./projectSource")).projectSource(file.name, files);
    else source = await (await import("./reactProject")).reactProject(files);
  } catch (err) {
    warning = err instanceof Error ? err.message : "无法组合项目文件。";
  }
  const archive = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: "application/zip" }));
  return { files, archive, source, warning };
}

export function ProjectViewer({ file, href, project, ...panel }: Project & PanelProps) {
  const [loaded, setLoaded] = useState<Loaded | null>();
  const [code, showCode] = useState(false);
  const [attempt, retry] = useState({ file, href, project });
  useEffect(() => {
    const controller = new AbortController();
    let archive: string | undefined;
    loadProject(attempt, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(result.archive);
          return;
        }
        archive = result.archive;
        setLoaded(result);
      },
      () => {
        if (!controller.signal.aborted) setLoaded(null);
      },
    );
    return () => {
      controller.abort();
      if (archive) URL.revokeObjectURL(archive);
    };
  }, [attempt]);
  const source = loaded?.source;
  return (
    <ArtifactPanel
      {...panel}
      title="项目预览"
      controls={
        loaded && (
          <>
            {source && (
              <button type="button" onClick={() => showCode(!code)}>
                {code ? "返回预览" : "项目源码"}
              </button>
            )}
            <a
              href={loaded.archive}
              download="project.zip"
              title="下载项目 ZIP"
              aria-label="下载项目 ZIP"
            >
              <Download size={17} />
            </a>
          </>
        )
      }
    >
      {loaded === undefined ? (
        <p role="status">
          <LoaderCircle className="spin" size={16} /> 正在校验 {project.length} 个文件…
        </p>
      ) : loaded === null ? (
        <p role="alert">
          项目文件读取或校验失败。
          <button
            type="button"
            onClick={() => {
              setLoaded(undefined);
              retry({ file, href, project });
            }}
          >
            重试
          </button>
        </p>
      ) : (
        <>
          <div className="artifact-hint">
            本轮生成的 {project.length} 个文件 · 入口 <bdi>{file.name}</bdi> · 不包含后续单文件编辑
            {loaded.source &&
              /\.[jt]sx$/.test(file.name) &&
              " · 请点击「运行交互预览」启动 React 应用"}
          </div>
          {loaded.warning && (
            <div className="artifact-hint" role="alert">
              {loaded.warning}
            </div>
          )}
          {!panel.minimized &&
            (code || !source ? (
              <Suspense fallback={<p role="status">正在加载项目源码…</p>}>
                <SourceTabs files={loaded.files} />
              </Suspense>
            ) : (
              <ArtifactPreview source={source} />
            ))}
        </>
      )}
    </ArtifactPanel>
  );
}
