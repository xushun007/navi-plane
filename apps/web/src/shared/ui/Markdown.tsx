import { type CodeHeaderProps, MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { HighlightedCode } from "../code/HighlightedCode";
import { CopyText } from "./CopyText";
import "./markdown.css";

function CodeHeader({ language, code }: CodeHeaderProps) {
  return (
    <div className="code-bar">
      <span>{language || "text"}</span>
      <CopyText text={code} label="复制代码" />
    </div>
  );
}

function SyntaxHighlighter({ language, code }: CodeHeaderProps) {
  return (
    <pre>
      <HighlightedCode source={code} name={language ?? ""} fence />
    </pre>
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
        SyntaxHighlighter,
        ...safeComponents,
      }}
    />
  );
});

export const MarkdownDocument = memo(function MarkdownDocument({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkBreaks]}
      skipHtml
      components={{
        ...safeComponents,
        code: ({ className, children }) => {
          const name = className?.match(/(?:^|\s)language-(\S+)/)?.[1];
          return name && typeof children === "string" ? (
            <HighlightedCode source={children} name={name} fence />
          ) : (
            <code>{children}</code>
          );
        },
      }}
    >
      {source}
    </ReactMarkdown>
  );
});
