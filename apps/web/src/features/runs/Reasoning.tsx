import type { ReasoningMessagePartProps } from "@assistant-ui/react";
import type { Run } from "@navi/protocol/public";
import { Brain, ChevronDown, LoaderCircle } from "lucide-react";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from "react";

export const RunContext = createContext<Run | null>(null);
export function Reasoning({ text }: Pick<ReasoningMessagePartProps, "text">) {
  const run = useContext(RunContext);
  const duration = run?.thinking?.durationMs;
  const active = run?.status === "RUNNING" && duration === null;
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? active;
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const box = panel.current;
    if (box && active && follow.current && text) box.scrollTop = box.scrollHeight;
  }, [active, text]);
  const label = active
    ? "正在思考"
    : duration != null
      ? duration < 50
        ? "已思考（用时未知）"
        : `已思考 ${(duration / 1000).toFixed(1)} 秒`
      : run?.status === "SUCCEEDED"
        ? "已思考"
        : "思考已中断";
  const title = (
    <>
      {active ? <LoaderCircle size={15} className="spin" /> : <Brain size={15} />}
      {label}
    </>
  );
  return (
    <div className="reasoning">
      {text ? (
        <button
          className="phase"
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setManual(!open)}
        >
          {title}
          <ChevronDown size={14} />
        </button>
      ) : (
        <span className="phase" aria-live="polite">
          {title}
        </span>
      )}
      {text && (
        <div
          id={id}
          hidden={!open}
          ref={panel}
          className="thought-text"
          onScroll={(event) => {
            const box = event.currentTarget;
            follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
