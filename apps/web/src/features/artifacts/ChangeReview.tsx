import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useLayoutEffect, useRef, useState } from "react";
import { attachLanguage } from "../../shared/code/language";
import { reviewLines } from "../../shared/code/reviewLines";
import "./change-review.css";

type Props = {
  path: string;
  original: string;
  proposed: string;
  readOnly?: boolean;
  onLine?: (number: number) => void;
  onChange: (value: string, pending: number) => void;
};
export function ChangeReview({
  path,
  original,
  proposed,
  readOnly = false,
  onChange,
  onLine,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [choice, choose] = useState<boolean>();
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      doc: proposed,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        reviewLines(onLine),
        unifiedMergeView({
          original,
          mergeControls: false,
          collapseUnchanged: { margin: 3, minSize: 6 },
          syntaxHighlightDeletions: true,
        }),
      ],
    });
    const detach = attachLanguage(view, path);
    return () => {
      detach();
      view.destroy();
    };
  }, [path, original, proposed, onLine]);
  // The diff is display-only. Decisions refer to complete, verified source strings.
  function decide(accept: boolean) {
    if (readOnly) return;
    choose(accept);
    onChange(accept ? proposed : original, 0);
  }
  return (
    <fieldset disabled={readOnly} className="change-review" aria-label="审阅文件修改">
      {!readOnly && (
        <div className="change-review-tools">
          <span role="status">
            {choice === undefined ? "待审阅" : choice ? "已接受此文件" : "已保留原文件"}
          </span>
          <button type="button" aria-pressed={choice === true} onClick={() => decide(true)}>
            接受此文件
          </button>
          <button type="button" aria-pressed={choice === false} onClick={() => decide(false)}>
            保留原文件
          </button>
        </div>
      )}
      <div ref={host} className="change-review-source" />
    </fieldset>
  );
}
