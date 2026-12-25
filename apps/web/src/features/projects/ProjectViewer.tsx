import { artifact } from "@navi/protocol/public";
import { FolderCode, LoaderCircle } from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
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
export type ProjectStatus = { dirty: boolean; saving: boolean; verified?: WebProject["project"] };
export type ProjectViewerProps = WebProject &
  PanelProps & {
    sourceFile?: string;
    navigation?: number;
    onStatus?: (value: ProjectStatus) => void;
    initialFiles?: Sources;
    onSave?: (files: Sources) => Promise<void>;
    versionControls?: ReactNode;
    readOnly?: boolean;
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
  onStatus,
  initialFiles,
  onSave,
  versionControls,
  readOnly,
  ...panel
}: ProjectViewerProps) {
  const [attempt, retry] = useState({ file, href, project });
  const [saved, setSaved] = useState<Sources | null | undefined>(initialFiles);
  const [draft, setDraft] = useState<Sources>();
  const [active, setActive] = useState(sourceFile);
  const [code, showCode] = useState(!!sourceFile);
  const [editing, edit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [location, move] = useState(navigation);
  const files = draft ?? saved;
  const dirty = !!draft && Object.keys(draft).some((name) => draft[name] !== saved?.[name]);
  const compiling = code ? undefined : files;
  if (location !== navigation) {
    move(navigation);
    setActive(sourceFile);
    showCode(!!sourceFile);
    if (code || sourceFile) setPreview(undefined);
  }
  useLayoutEffect(() => {
    onStatus?.({ dirty, saving, verified: saved ? project : undefined });
  }, [dirty, saving, saved, project, onStatus]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (saved !== undefined) return;
    const controller = new AbortController();
    loadProject(attempt, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setSaved(result);
      },
      () => {
        if (!controller.signal.aborted) setSaved(null);
      },
    );
    return () => controller.abort();
  }, [attempt, saved]);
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
  const change = useCallback(
    (name: string, content: string) => {
      setDraft((previous) => {
        const current = previous ?? saved;
        if (!current || !Object.hasOwn(current, name) || current[name] === content) return previous;
        return { ...current, [name]: content };
      });
    },
    [saved],
  );
  async function save() {
    if (!files || !onSave || saving || !dirty) return;
    const invalid = Object.entries(files).find(
      ([name, content]) => !artifact.safeParse({ name, content }).success,
    );
    if (invalid) {
      setError(`${invalid[0]} 无法保存，请检查文本是否有效、非空且不超过 128000 个字符。`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(files);
      setSaved(files);
      setDraft(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }
  function leave() {
    if (dirty && !window.confirm("放弃未保存的修改？")) return;
    setDraft(undefined);
    setPreview(undefined);
    setError("");
    edit(false);
    showCode(true);
  }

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
                disabled={saving}
                onClick={() => {
                  setPreview(undefined);
                  showCode(!code);
                }}
              >
                {code ? (editing ? "预览草稿" : "返回预览") : editing ? "继续编辑" : "项目源码"}
              </button>
              {!editing && !readOnly && (
                <button
                  type="button"
                  onClick={() => {
                    edit(true);
                    showCode(true);
                  }}
                >
                  编辑项目
                </button>
              )}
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
              setSaved(undefined);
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
          {editing && (
            <div className="artifact-tools project-draft">
              <span>{dirty ? "草稿未保存" : "无未保存的修改"}</span>
              {onSave && (
                <button type="button" disabled={saving || !dirty} onClick={save}>
                  {saving ? "保存中…" : "保存为新版"}
                </button>
              )}
              <button type="button" disabled={saving} onClick={leave}>
                {dirty ? "放弃修改" : "结束编辑"}
              </button>
            </div>
          )}
          {error && (
            <div className="artifact-hint" role="alert">
              {error}
            </div>
          )}
          {preview && "warning" in preview && (
            <div className="artifact-hint" role="alert">
              {preview.warning}
            </div>
          )}
          {!panel.minimized &&
            (code ? (
              <Suspense fallback={<p role="status">正在加载项目源码…</p>}>
                <SourceTabs
                  key={`${navigation}-${editing}`}
                  files={files}
                  sourceFile={active}
                  onActive={setActive}
                  saving={saving}
                  onChange={editing ? change : undefined}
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
