import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";

type Props = {
  source: string;
  original?: string;
  readOnly: boolean;
  onChange: (value: string) => void;
};
export function WorkspaceEditor({ source, original, readOnly, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef({ source, onChange });
  useLayoutEffect(() => {
    current.current = { source, onChange };
  }, [source, onChange]);
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      doc: current.current.source,
      extensions: [
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ "aria-label": "文件内容", tabindex: "0" }),
        // Split only at LF so untouched CRLF and mixed line endings round-trip.
        EditorState.lineSeparator.of(
          current.current.source.includes("\r\n") && !/(^|[^\r])\n/.test(current.current.source)
            ? "\r\n"
            : "\n",
        ),
        lineNumbers(),
        EditorView.lineWrapping,
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        original === undefined
          ? []
          : unifiedMergeView({ original, mergeControls: false, syntaxHighlightDeletions: false }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) current.current.onChange(update.state.sliceDoc());
        }),
      ],
    });
    return () => view.destroy();
  }, [original, readOnly]);
  return <div className="work-editor" ref={host} />;
}
