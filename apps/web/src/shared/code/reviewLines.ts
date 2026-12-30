import { lineNumbers } from "@codemirror/view";

export function reviewLines(onLine?: (number: number) => void) {
  if (!onLine) return lineNumbers();
  return lineNumbers({
    domEventHandlers: {
      click(view, block, event) {
        // A line can share a block with a deletion or a collapsed widget.
        // Only act on the actual number, never an adjacent blank gutter.
        const line = view.state.doc.lineAt(block.from).number;
        if (
          !(event.target instanceof Element) ||
          event.target.closest(".cm-gutterElement")?.textContent !== String(line)
        )
          return false;
        onLine(line);
        return true;
      },
    },
  });
}
