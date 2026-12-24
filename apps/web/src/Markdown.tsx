import { type CodeHeaderProps, MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { Check, Copy } from "lucide-react";
import { memo, useEffect, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import "./markdown.css";

function CodeHeader({ language, code }: CodeHeaderProps) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="code-bar">
      <span>{language || "text"}</span>
      <button type="button" onClick={copy}>
        {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
        {state === "failed" ? "复制失败" : state === "copied" ? "已复制" : "复制代码"}
      </button>
    </div>
  );
}

const safeComponents = {
  a: ({ href, children }) =>
    href && /^https?:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      children
    ),
  img: ({ alt }) => <span>{alt || "图片"}</span>,
  table: ({ children }) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
} satisfies Components;

export const Markdown = memo(function Markdown() {
  return (
    <MarkdownTextPrimitive
      className="markdown"
      defer
      remarkPlugins={[remarkGfm, remarkBreaks]}
      skipHtml
      components={{
        CodeHeader,
        ...safeComponents,
      }}
    />
  );
});

export const MarkdownDocument = memo(function MarkdownDocument({ source }: { source: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} skipHtml components={safeComponents}>
      {source}
    </ReactMarkdown>
  );
});
