import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function CopyText({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  const feedback = state === "failed" ? "复制失败" : state === "copied" ? "已复制" : "";
  return (
    <button type="button" onClick={copy} aria-live="polite">
      {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      {feedback || label}
    </button>
  );
}
