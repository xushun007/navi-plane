import {
  type ArtifactRef,
  type FileInfo,
  type ProjectDecision,
  projectHistory,
  type ReviewState,
  type Run,
  reviewState,
} from "@navi/protocol/public";
import { Download, GitPullRequest, X } from "lucide-react";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";
import { ArtifactPreview } from "../artifacts/ArtifactPreview";
import { network, readSource } from "../artifacts/readSource";
import { compileProject, loadProject } from "./ProjectViewer";
import "./proposal.css";

const Review = lazy(async () => ({
  default: (await import("../artifacts/ChangeReview")).ChangeReview,
}));
type Props = { run: Run; files: FileInfo[]; reference: ArtifactRef };
type Changes = Record<string, { value: string; pending: number }>;
type Diff = {
  entry: string;
  before: Record<string, string>;
  after: Record<string, string>;
  stale: boolean;
};

async function loadDiff({ run, files, reference }: Props, signal: AbortSignal): Promise<Diff> {
  const prefix = `/v1/sessions/${run.sessionId}/files/`;
  const href = prefix + reference.fileId;
  const res = await fetch(`${href}/project-versions`, { ...network, signal });
  if (!res.ok) throw new Error();
  const history = projectHistory.parse(await res.json());
  const project = history[(reference.projectVersion ?? 0) - 1];
  const file = project?.find((f) => f.id === reference.baseId);
  if (!file || !history[0].some((f) => f.id === reference.fileId && f.name === file.name))
    throw new Error();
  const [before, edits] = await Promise.all([
    loadProject({ file, href, project }, signal),
    Promise.all(
      files.map(async (f) => [f.name, await readSource(f, prefix + f.id, signal)] as const),
    ),
  ]);
  if (edits.some(([name]) => !Object.hasOwn(before, name))) throw new Error();
  return {
    entry: file.name,
    before,
    after: Object.fromEntries(edits),
    stale: history.length !== reference.projectVersion,
  };
}

export function ProjectProposal(props: Props) {
  const { run, files, reference } = props;
  const url = `/v1/runs/${run.id}/project-review`;
  const [state, setState] = useState<ReviewState>();
  const [open, show] = useState(false);
  const [data, setData] = useState<Diff>();
  const [error, fail] = useState("");
  const [saving, save] = useState(false);
  const [active, select] = useState(files[0].name);
  const [changes, setChanges] = useState<Changes>({});
  const [preview, display] = useState<string>();
  const openDiff = useEffectEvent((signal: AbortSignal) => loadDiff(props, signal));
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function load() {
      const res = await fetch(url, { ...network, signal });
      if (!res.ok) throw new Error();
      const decision = reviewState.parse(await res.json());
      if (controller.signal.aborted) return;
      setState(decision);
      if (open) {
        const diff = await openDiff(signal);
        if (!controller.signal.aborted) setData(diff);
      }
    }
    load().catch(() => {
      if (!controller.signal.aborted) fail("无法读取或校验提案，请关闭后重试。");
    });
    return () => controller.abort();
  }, [url, open]);
  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    el.showModal();
    return () => el.close();
  }, [open]);
  const done = state && state.status !== "pending";
  const pending = files.reduce((n, f) => n + (changes[f.name]?.pending ?? 1), 0);
  const edited = files.flatMap(({ name }) =>
    changes[name] && changes[name].value !== data?.before[name]
      ? [{ name, content: changes[name].value }]
      : [],
  );
  function close() {
    if (saving) return;
    if (
      !done &&
      data &&
      Object.values(changes).some((v) => !v.pending) &&
      !window.confirm("关闭后将重置本次审阅选择，保留原始提案。")
    )
      return;
    show(false);
    setChanges({});
    setData(undefined);
    display(undefined);
    fail("");
  }
  async function finish(action: "reject" | "apply" | "preview") {
    if (!data || saving) return;
    save(true);
    fail("");
    try {
      if (action !== "reject") {
        const next = {
          ...data.before,
          ...Object.fromEntries(edited.map((f) => [f.name, f.content])),
        };
        const result = await compileProject(data.entry, next);
        if ("warning" in result) {
          fail(result.warning);
          return;
        }
        if (action === "preview") {
          display(result.source);
          return;
        }
      }
      const decision: ProjectDecision =
        action === "reject" ? { action } : { action, files: edited };
      const res = await fetch(url, {
        ...network,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(decision),
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 409) {
        setData({ ...data, stale: true });
        return;
      }
      if (!res.ok) throw new Error();
      const result = reviewState.parse(await res.json());
      setState(result);
      if (result.status === "applied")
        window.dispatchEvent(
          new CustomEvent("navi:project-saved", { detail: { fileId: reference.fileId } }),
        );
      show(false);
      setChanges({});
      setData(undefined);
      display(undefined);
    } catch {
      fail("未确认审阅结果，请重新打开核对。");
    } finally {
      save(false);
    }
  }
  const label =
    state?.status === "applied"
      ? `已应用到 v${state.version}`
      : state?.status === "rejected"
        ? "已拒绝"
        : "审阅修改";
  return (
    <div className="files">
      <button
        className="project-card"
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          fail("");
          show(true);
        }}
      >
        <GitPullRequest size={20} />
        <span>
          <strong>项目修改提案</strong>
          <small>
            基于 v{reference.projectVersion} · {files.length} 个文件
          </small>
        </span>
        {label}
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="artifact-dialog proposal"
          aria-label="审阅项目修改"
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
        >
          <div className="artifact-tools">
            <strong>审阅项目修改 · v{reference.projectVersion}</strong>
            <button type="button" aria-label="关闭审阅" onClick={close} disabled={saving}>
              <X size={18} />
            </button>
          </div>
          {error && (
            <p className="artifact-hint" role="alert">
              {error}
            </p>
          )}
          {!data && !error && <p role="status">正在校验原文件与修改提案…</p>}
          {data && (
            <>
              {done ? (
                <div className="artifact-hint">{label} · 以下是模型原始提案</div>
              ) : data.stale ? (
                <div role="alert" className="artifact-hint">
                  项目已有新版本。请引用最新版本重新提出修改。
                </div>
              ) : null}
              <div className="artifact-tools proposal-tabs">
                {files.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={!preview && active === f.name}
                    onClick={() => {
                      select(f.name);
                      display(undefined);
                    }}
                  >
                    {f.name}
                  </button>
                ))}
                <a
                  href={`/v1/sessions/${run.sessionId}/files/${files.find((f) => f.name === active)?.id}`}
                  download={active}
                  aria-label="下载原始提案文件"
                  title="下载原始提案文件"
                >
                  <Download size={16} />
                </a>
              </div>
              <Suspense fallback={<p role="status">正在加载差异…</p>}>
                {files.map((f) => (
                  <div key={f.id} className="proposal-file" hidden={!!preview || f.name !== active}>
                    <Review
                      path={f.name}
                      original={data.before[f.name]}
                      proposed={data.after[f.name]}
                      readOnly={!!done || saving || data.stale}
                      onChange={(value, count) =>
                        setChanges((prev) =>
                          prev[f.name]?.value === value && prev[f.name]?.pending === count
                            ? prev
                            : { ...prev, [f.name]: { value, pending: count } },
                        )
                      }
                    />
                  </div>
                ))}
              </Suspense>
              {preview && <ArtifactPreview source={preview} />}
              {!done && (
                <div className="artifact-tools proposal-actions">
                  <span>
                    {pending ? `待审阅 ${pending} 个文件` : `已选择 ${edited.length} 个文件`}
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      if (window.confirm("拒绝整份提案？项目将保持不变。")) void finish("reject");
                    }}
                  >
                    拒绝提案
                  </button>
                  <button
                    type="button"
                    disabled={saving || !!pending || !edited.length}
                    onClick={() => (preview ? display(undefined) : void finish("preview"))}
                  >
                    {preview ? "返回审阅" : "预览结果"}
                  </button>
                  <button
                    className="proposal-submit"
                    type="button"
                    disabled={saving || !!pending || !edited.length || data.stale}
                    onClick={() => void finish("apply")}
                  >
                    应用为新版本
                  </button>
                </div>
              )}
            </>
          )}
        </dialog>
      )}
    </div>
  );
}
