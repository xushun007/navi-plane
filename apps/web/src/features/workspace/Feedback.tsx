import { useLayoutEffect, useMemo, useRef, useState } from "react";

export type Side = "before" | "after";
type Comment = { path: string; side: Side; line: number; text: string };
export type Note = Comment & { id: string };
const labels = { before: "修改前", after: "修改后" };

export function FeedbackEditor({
  path,
  source,
  initial,
  close,
  add,
  notes,
}: {
  path: string;
  source: Record<Side, string>;
  initial: { side: Side; line: number };
  close: () => void;
  notes: Note[];
  add: (note: Note) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [side, setSide] = useState(initial.side);
  const [text, setText] = useState("");
  const lines = useMemo(() => source[side].split(/\r\n?|\n/), [source, side]);
  const [line, select] = useState(String(initial.line));
  const note = { path, side, line: Number(line), text: text.trim() };
  const overflow = feedbackText([...notes, note]).length > 1000;
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="work-comment"
      aria-label="行反馈"
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (note.text && !overflow) {
            add({ id: crypto.randomUUID(), ...note });
            close();
          }
        }}
      >
        <strong>{path}</strong>
        <div>
          <select
            aria-label="文件版本"
            value={side}
            onChange={(event) => setSide(event.target.value === "before" ? "before" : "after")}
          >
            {source.before && <option value="before">修改前</option>}
            {source.after && <option value="after">修改后</option>}
          </select>
          <label>
            第{" "}
            <input
              type="number"
              aria-label="行号"
              required
              min={1}
              max={lines.length}
              value={line}
              onChange={(event) => select(event.target.value)}
            />{" "}
            行
          </label>
        </div>
        <code>{lines[Number(line) - 1]}</code>
        <textarea
          autoFocus
          aria-label="修改意见"
          placeholder="希望怎样修改？"
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={3}
          maxLength={1000}
        />
        {overflow && <span role="alert">反馈合计超过 1000 个字符，请精简后再添加。</span>}
        <div>
          <button type="button" onClick={close}>
            取消
          </button>
          <button type="submit" disabled={!note.text || overflow}>
            添加反馈
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function describe(note: Comment) {
  return `${note.path}:${note.line}（${labels[note.side]}）${note.text}`;
}

export function feedbackText(notes: Comment[]) {
  return ["请核对当前文件并处理以下历史变更反馈：", ...notes.map(describe)].join("\n");
}
