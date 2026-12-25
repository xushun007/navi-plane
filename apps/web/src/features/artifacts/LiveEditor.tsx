import { lazy, Suspense, useEffect, useState } from "react";
import { StaticView } from "./ArtifactPreview";

const SandpackEditor = lazy(() => import("../projects/SandpackEditor"));
export function LiveEditor({
  draft,
  readOnly,
  change,
}: {
  draft: string;
  readOnly: boolean;
  change: (value: string) => void;
}) {
  const [live, toggle] = useState(true);
  const [rendered, render] = useState(draft);
  useEffect(() => {
    if (!live || draft === rendered) return;
    const timer = window.setTimeout(() => render(draft), 300);
    return () => window.clearTimeout(timer);
  }, [live, draft, rendered]);
  return (
    <div className="artifact-live">
      <Suspense fallback={<p role="status">正在加载代码编辑器…</p>}>
        <SandpackEditor draft={draft} change={change} readOnly={readOnly} />
      </Suspense>
      <div className="artifact-livebar">
        <strong>实时静态预览</strong>
        <span>{live && draft !== rendered ? "更新中…" : "脚本已禁用"}</span>
        <button
          type="button"
          aria-expanded={live}
          onClick={() => {
            render(draft);
            toggle(!live);
          }}
        >
          {live ? "收起预览" : "展开预览"}
        </button>
      </div>
      {live && <StaticView source={rendered} compact />}
    </div>
  );
}
