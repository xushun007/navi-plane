import {
  getChunks,
  getOriginalDoc,
  originalDocChangeEffect,
  unifiedMergeView,
  updateOriginalDoc,
} from "@codemirror/merge";
import { ChangeSet, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useLayoutEffect, useRef, useState } from "react";
import "./change-review.css";

type Props = {
  original: string;
  proposed: string;
  onChange: (value: string, pending: number) => void;
  readOnly?: boolean;
};

// CodeMirror normalizes CRLF during chunk replacement. The artifact schema
// forbids NUL, so it is a reversible stand-in for CR, even for mixed endings.
function encode(source: string) {
  return source.replaceAll("\r", "\0");
}

function control(type: "accept" | "reject", apply: (event: MouseEvent) => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.name = type;
  button.textContent = type === "accept" ? "接受" : "拒绝";
  button.onclick = apply;
  return button;
}

// Decisions move the base and proposal toward each other. An accepted
// change already belongs to the current base, so keep it when rejecting the rest.
function resolveRemaining(view: EditorView, accept: boolean) {
  const { state } = view;
  const base = getOriginalDoc(state);
  if (accept) {
    const changes = ChangeSet.of({ from: 0, to: base.length, insert: state.doc }, base.length);
    view.dispatch({ effects: originalDocChangeEffect(state, changes) });
  } else {
    view.dispatch({ changes: { from: 0, to: state.doc.length, insert: base } });
  }
}

export function ChangeReview({ original, proposed, onChange, readOnly = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const notify = useRef(onChange);
  const [pending, setPending] = useState(0);
  useLayoutEffect(() => {
    notify.current = onChange;
  }, [onChange]);
  useLayoutEffect(() => {
    if (!host.current) return;
    function publish(state: EditorState) {
      const count = getChunks(state)?.chunks.length ?? 0;
      setPending(count);
      notify.current(state.doc.toString().replaceAll("\0", "\r"), count);
    }
    const view = new EditorView({
      parent: host.current,
      doc: encode(proposed),
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        lineNumbers(),
        unifiedMergeView({
          original: encode(original),
          mergeControls: control,
          collapseUnchanged: { margin: 3, minSize: 6 },
          syntaxHighlightDeletions: false,
        }),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged ||
            update.transactions.some((t) => t.effects.some((e) => e.is(updateOriginalDoc)))
          )
            publish(update.state);
        }),
      ],
    });
    editor.current = view;
    publish(view.state);
    return () => {
      view.destroy();
      editor.current = null;
    };
  }, [original, proposed]);
  function decide(accept: boolean) {
    if (!readOnly && editor.current && pending) resolveRemaining(editor.current, accept);
  }
  return (
    <fieldset disabled={readOnly} className="change-review" aria-label="审阅文件修改">
      <div className="change-review-tools">
        <span role="status">{pending ? `待审阅 ${pending} 处` : "已审阅全部修改"}</span>
        <button type="button" disabled={!pending} onClick={() => decide(true)}>
          全部接受
        </button>
        <button type="button" disabled={!pending} onClick={() => decide(false)}>
          全部拒绝
        </button>
      </div>
      <div ref={host} className="change-review-source" />
    </fieldset>
  );
}
