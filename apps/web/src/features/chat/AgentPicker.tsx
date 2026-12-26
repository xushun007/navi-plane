import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../shared/ui/Button";
import { AgentCapabilities } from "./AgentCapabilities";
import { agentName, fields, type Option, preferred, role } from "./targets";
import "./picker.css";

type Props = {
  options: Option[];
  selected?: Option;
  disabled: boolean;
  choose: (ref: string) => void;
};

export function AgentPicker({ options, selected, disabled, choose }: Props) {
  const agents = [...new Map(options.map((t) => [role(t), t])).values()];
  const [draft, setDraft] = useState<Option>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (draft && !dialog.current?.open) dialog.current?.showModal();
  }, [draft]);
  return (
    <>
      <select
        aria-label="选择 Agent"
        disabled={disabled || !agents.length}
        value={selected ? role(selected) : "unavailable:"}
        onChange={(e) => {
          const next = preferred(
            options.filter((t) => role(t) === e.target.value),
            selected,
          );
          if (next) choose(next.ref);
        }}
      >
        {!selected && (
          <option value="unavailable:" disabled>
            {agents.length ? "请重新选择" : "暂无可用 Agent"}
          </option>
        )}
        {agents.map((t) => (
          <option key={role(t)} value={role(t)}>
            {agentName(t)}
            {agents.some((other) => role(other) !== role(t) && agentName(other) === agentName(t)) &&
            t.agent
              ? ` · ${role(t)}`
              : ""}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="advanced-trigger"
        disabled={disabled || !selected}
        onClick={() => setDraft(selected)}
      >
        <SlidersHorizontal size={15} />
        高级设置
      </button>
      {draft &&
        createPortal(
          <dialog
            ref={dialog}
            className="agent-dialog"
            aria-labelledby="agent-settings"
            onClose={() => setDraft(undefined)}
          >
            <div className="picker-heading">
              <h2 id="agent-settings">高级设置</h2>
              <Button
                variant="ghost"
                aria-label="关闭高级设置"
                onClick={() => dialog.current?.close()}
              >
                <X size={18} />
              </Button>
            </div>
            <p>{agentName(draft)} · 发送首条消息后，这些设置将固定。</p>
            {options.some((t) => t.ref === draft.ref) ? (
              <>
                {fields(options, draft).map(({ label, value, values, select }) => (
                  <label key={label}>
                    {label}
                    <select
                      aria-label={label}
                      value={value}
                      disabled={values.length === 1}
                      onChange={(e) => {
                        const next = select(e.target.value);
                        if (next) setDraft(next);
                      }}
                    >
                      {values.map((v) => (
                        <option value={v} key={v}>
                          {label === "配置版本" ? v.slice(0, 8) : v}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                <AgentCapabilities target={draft} />
                {draft.cloud && (
                  <div className="cloud-notice">
                    执行命令时会向云端发送工作区和文本附件，可能产生沙箱费用。
                    {draft.cloud.allowedDomains && (
                      <p>仅允许访问 {draft.cloud.allowedDomains.join("、")}</p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p role="alert">当前版本不可用，请关闭设置后重新选择。</p>
            )}
            <div className="picker-actions">
              <Button variant="outline" onClick={() => dialog.current?.close()}>
                取消
              </Button>
              <Button
                disabled={disabled || !options.some((t) => t.ref === draft.ref)}
                onClick={() => {
                  choose(draft.ref);
                  dialog.current?.close();
                }}
              >
                应用
              </Button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
