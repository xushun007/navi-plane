import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function CopyText({
  text,
  label,
  compact = false,
}: {
  text: string;
  label: string;
  compact?: boolean;
}) {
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
    <button
      type="button"
      onClick={copy}
      title={compact ? label : undefined}
      aria-label={compact ? feedback || label : undefined}
      aria-live="polite"
    >
      {state === "copied" ? <Check size={14} /> : <Copy size={14} />}
      {feedback || (!compact && label)}
    </button>
  );
}
