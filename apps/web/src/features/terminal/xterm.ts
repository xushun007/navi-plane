import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

export function mountTerminal(
  container: HTMLElement,
  input: (data: string) => void,
  resize: (size: { cols: number; rows: number }) => void,
) {
  const term = new Terminal({
    theme: { background: "#101722", foreground: "#ebeff7", cursor: "#98e6c7" },
    fontFamily: 'Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    lineHeight: 1.22,
    cursorBlink: true,
    disableStdin: true,
    logLevel: "off",
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container);
  fit.fit();
  const observer = new ResizeObserver(() => fit.fit());
  observer.observe(container);
  term.onResize(resize);
  term.onData(input);
  return {
    enable() {
      term.options.disableStdin = false;
      resize({ cols: term.cols, rows: term.rows });
      term.focus();
    },
    disable() {
      term.options.disableStdin = true;
    },
    write(base64: string) {
      // Keep the UTF-8 decoder in xterm so split multibyte sequences survive frame boundaries.
      term.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    },
    dispose() {
      observer.disconnect();
      term.dispose();
    },
  };
}
