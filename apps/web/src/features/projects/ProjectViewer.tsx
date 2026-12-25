import { FolderCode, LoaderCircle } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { ArtifactPanel, type PanelProps } from "../artifacts/ArtifactPanel";
import { ArtifactPreview } from "../artifacts/ArtifactPreview";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import { readSource } from "../artifacts/readSource";
import type { WebProject } from "./projectEntry";
import "./project.css";

const SourceTabs = lazy(async () => ({
  default: (await import("./SandpackProject")).SandpackProject,
}));
type Sources = Record<string, string>;

const Archive = lazy(() => import("./ProjectArchive"));
export type ProjectViewerProps = WebProject &
  PanelProps & {
    sourceFile?: string;
    navigation?: number;
    onVerified?: (manifest: WebProject["project"]) => void;
    versionControls?: ReactNode;
  };
type Preview = { source: string } | { warning: string };

export function ProjectCard({ document }: { document: WebProject }) {
  const { open } = useArtifactPanel();
  const react = /\.[jt]sx$/i.test(document.file.name);
  return (
    <button
      type="button"
      className="project-card"
      aria-haspopup="dialog"
      onClick={() => open(document)}
    >
      <FolderCode size={22} />
      <span>
        <strong>{react ? "React" : "网页"}项目</strong>
        <small>{document.project.length} 个文件 · 打开项目</small>
      </span>
      预览项目
    </button>
  );
}

export async function loadProject(
  { href, project }: WebProject,
  signal: AbortSignal,
): Promise<Sources> {
  const base = href.slice(0, href.lastIndexOf("/") + 1);
  const entries = await Promise.all(
    project.map(async (f) => [f.name, await readSource(f, base + f.id, signal)] as const),
  );
  const files = Object.fromEntries(entries);
  if (Object.keys(files).length !== entries.length) throw new Error("Duplicate file");
  return files;
}

export async function compileProject(entry: string, files: Sources): Promise<Preview> {
  try {
    if (/\.html$/i.test(entry))
      return { source: (await import("./projectSource")).projectSource(entry, files) };
    const { reactProject } = await import("./reactProject");
    return { source: await reactProject(files) };
  } catch (err) {
    return { warning: err instanceof Error ? err.message : "无法组合项目文件。" };
  }
}

export function ProjectViewer({
  file,
  href,
  project,
  sourceFile,
  navigation = 0,
  onVerified,
  versionControls,
  ...panel
}: ProjectViewerProps) {
  const [attempt, retry] = useState({ file, href, project });
  const [files, setFiles] = useState<Sources | null>();
  const [active, setActive] = useState(sourceFile);
  const [code, showCode] = useState(!!sourceFile);
  const [preview, setPreview] = useState<Preview>();
  const [location, move] = useState(navigation);
  const compiling = code ? undefined : files;
  if (location !== navigation) {
    move(navigation);
    setActive(sourceFile);
    showCode(!!sourceFile);
    if (code || sourceFile) setPreview(undefined);
  }
  useLayoutEffect(() => {
    if (files) onVerified?.(project);
  }, [files, project, onVerified]);
  useEffect(() => {
    if (files !== undefined) return;
    const controller = new AbortController();
    loadProject(attempt, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setFiles(result);
      },
      () => {
        if (!controller.signal.aborted) setFiles(null);
      },
    );
    return () => controller.abort();
  }, [attempt, files]);
  useEffect(() => {
    if (!compiling) return;
    let current = true;
    compileProject(file.name, compiling).then((result) => {
      if (!current) return;
      setPreview(result);
      if ("warning" in result) showCode(true);
    });
    return () => {
      current = false;
    };
  }, [compiling, file.name]);
  return (
    <ArtifactPanel
      {...panel}
      title="项目预览"
      controls={
        <>
          {versionControls}
          {files && (
            <>
              <button
                type="button"
                onClick={() => {
                  setPreview(undefined);
                  showCode(!code);
                }}
              >
                {code ? "返回预览" : "项目源码"}
              </button>
              <Suspense fallback={null}>
                <Archive files={files} />
              </Suspense>
            </>
          )}
        </>
      }
    >
      {files === undefined ? (
        <p role="status">
          <LoaderCircle className="spin" size={16} /> 正在校验 {project.length} 个文件…
        </p>
      ) : files === null ? (
        <p role="alert">
          项目文件读取或校验失败。
          <button
            type="button"
            onClick={() => {
              setFiles(undefined);
              retry({ file, href, project });
            }}
          >
            重试
          </button>
        </p>
      ) : (
        <>
          <div className="artifact-hint">
            {project.length} 个文件 · 入口 <bdi>{file.name}</bdi>
            {code
              ? " · 本地源码不执行脚本"
              : /\.[jt]sx$/i.test(file.name) && " · 请点击「运行交互预览」启动 React 应用"}
          </div>
          {preview && "warning" in preview && (
            <div className="artifact-hint" role="alert">
              {preview.warning}
            </div>
          )}
          {!panel.minimized &&
            (code ? (
              <Suspense fallback={<p role="status">正在加载项目源码…</p>}>
                <SourceTabs
                  key={navigation}
                  files={files}
                  sourceFile={active}
                  onActive={setActive}
                />
              </Suspense>
            ) : preview && "source" in preview ? (
              <ArtifactPreview source={preview.source} />
            ) : (
              <p role="status">正在生成预览…</p>
            ))}
        </>
      )}
    </ArtifactPanel>
  );
}
