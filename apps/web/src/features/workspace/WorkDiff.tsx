import { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { type WorkChange, workSources } from "@navi/protocol/public";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { attachLanguage } from "../../shared/code/language";
import { reviewLines } from "../../shared/code/reviewLines";
import { ChangeReview } from "../artifacts/ChangeReview";
import { FeedbackEditor, type Note, type Side } from "./Feedback";

type Source = { before: string; after: string };
function Split({
  path,
  source,
  before,
  after,
}: {
  path: string;
  source: Source;
  before?: (line: number) => void;
  after?: (line: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const extensions = [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
    ];
    const view = new MergeView({
      parent: ref.current,
      a: { doc: source.before, extensions: [...extensions, reviewLines(before)] },
      b: { doc: source.after, extensions: [...extensions, reviewLines(after)] },
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    const left = attachLanguage(view.a, path),
      right = attachLanguage(view.b, path);
    return () => {
      left();
      right();
      view.destroy();
    };
  }, [path, source, before, after]);
  return <div className="work-split" ref={ref} />;
}
export function WorkDiff({
  item,
  url,
  split,
  notes,
  add,
}: {
  item: WorkChange;
  url: string;
  split: boolean;
  notes: Note[];
  add: (note: Note) => void;
}) {
  const [editing, edit] = useState<{ side: Side; line: number }>();
  const before = useCallback((line: number) => edit({ side: "before", line }), []);
  const after = useCallback((line: number) => edit({ side: "after", line }), []);
  const [source, set] = useState<Source | null>();
  const [retry, again] = useState(0);
  useEffect(() => {
    if (item.format !== "text") return;
    const request = new AbortController();
    if (retry > 0) set(undefined);
    fetch(`${url}?path=${encodeURIComponent(item.path)}`, {
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
    })
      .then(async (res) => {
        if (!res.ok) throw Error();
        return workSources.parse(await res.json());
      })
      .then((data) => {
        if (!request.signal.aborted) set(data);
      })
      .catch(() => {
        if (!request.signal.aborted) set(null);
      });
    return () => request.abort();
  }, [item, url, retry]);
  if (item.format !== "text")
    return (
      <p className="artifact-hint">
        {
          { binary: "二进制文件", large: "两版合计超过 256 KiB", directory: "目录或路径类型变更" }[
            item.format
          ]
        }
        ，无逐行对比。
      </p>
    );
  if (source === null)
    return (
      <button type="button" onClick={() => again(retry + 1)}>
        文件读取失败，重试
      </button>
    );
  if (!source) return <p role="status">正在读取文件…</p>;
  if (!source.before && !source.after) return <p className="artifact-hint">空文件</p>;
  if (source.before.replace(/\r\n?/g, "\n") === source.after.replace(/\r\n?/g, "\n"))
    return <p className="artifact-hint">仅换行符格式变化</p>;
  return (
    <>
      <div className="work-feedback-tools">
        <span>{split ? "左侧修改前 · 右侧修改后" : "修改前 → 修改后"}</span>
        <button type="button" onClick={() => (source.after ? after : before)(1)}>
          行反馈
        </button>
        {(source.after || split) && <span>也可点击行号</span>}
      </div>
      {editing && (
        <FeedbackEditor
          path={item.path}
          source={source}
          initial={editing}
          close={() => edit(undefined)}
          notes={notes}
          add={add}
        />
      )}
      {split ? (
        <Split
          path={item.path}
          source={source}
          before={source.before ? before : undefined}
          after={source.after ? after : undefined}
        />
      ) : (
        <ChangeReview
          path={item.path}
          original={source.before}
          proposed={source.after}
          onLine={source.after ? after : undefined}
          readOnly
          onChange={() => {}}
        />
      )}
    </>
  );
}
