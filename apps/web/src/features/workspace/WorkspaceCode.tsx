import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";
import { attachLanguage } from "../../shared/code/language";

export function WorkspaceCode({ source, path }: { source: string; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      doc: source,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({
          "aria-label": "文件内容",
          "aria-readonly": "true",
          tabindex: "0",
        }),
        lineNumbers(),
        EditorView.lineWrapping,
      ],
    });
    const detach = attachLanguage(view, path);
    return () => {
      detach();
      view.destroy();
    };
  }, [path, source]);
  return <div className="work-editor" ref={host} />;
}
