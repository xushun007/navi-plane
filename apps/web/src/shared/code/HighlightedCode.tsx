import { memo, type ReactNode, useEffect, useState } from "react";

type Props = { source: string; name: string; fence?: boolean };
export const HighlightedCode = memo(function HighlightedCode({
  source,
  name,
  fence = false,
}: Props) {
  const [result, setResult] = useState<{ source: string; name: string; children: ReactNode[] }>();
  useEffect(() => {
    if (!name || !source || source.length > 128000) return;
    let live = true;
    async function render() {
      const { tokens } = await import("./language");
      if (!live) return;
      const spans = await tokens(source, name, fence);
      if (!live || !spans?.length) return;
      // Keep untouched whitespace and the unstyled suffix, including CRLF and trailing newlines.
      const children: ReactNode[] = [];
      let cursor = 0;
      for (const { from, to, style } of spans) {
        if (cursor < from) children.push(source.slice(cursor, from));
        children.push(
          <span key={from} className={style}>
            {source.slice(from, to)}
          </span>,
        );
        cursor = to;
      }
      children.push(source.slice(cursor));
      setResult({ source, name, children });
    }
    // Avoid reparsing a streamed code fence for every token.
    const timer = setTimeout(() => void render().catch(() => {}), fence ? 100 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [source, name, fence]);
  return (
    <code className="source-code">
      {result?.source === source && result.name === name ? result.children : source}
    </code>
  );
});
