import { ChevronDown, X } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../shared/ui/Button";
import { agentName, fields, network, type Option, preferred, role } from "./targets";
import "./picker.css";

type Props = {
  options: Option[];
  selected?: Option;
  disabled: boolean;
  choose: (ref: string) => void;
};

export function AgentPicker({ options, selected, disabled, choose }: Props) {
  const agents = [...new Map(options.map((t) => [role(t), t])).values()];
  const [draftRef, setDraftRef] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const draft = options.find((t) => t.ref === draftRef);
  const settings = draft ? fields(options, draft) : [];
  const title = selected ? agentName(selected) : options.length ? "重新选择助手" : "暂无可用助手";
  if (!options.length || (selected && options.length === 1 && !selected.cloud?.allowedDomains)) {
    return <span className="agent-name">{title}</span>;
  }
  return (
    <>
      <button
        type="button"
        className="advanced-trigger"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setDraftRef(selected?.ref);
          dialog.current?.showModal();
        }}
      >
        <span className="agent-name">{title}</span>
        <ChevronDown size={15} />
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="agent-dialog"
          aria-labelledby="agent-settings"
          onClose={() => setDraftRef(undefined)}
        >
          <div className="picker-heading">
            <h2 id="agent-settings">会话设置</h2>
            <Button
              variant="ghost"
              aria-label="关闭会话设置"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </Button>
          </div>
          <p>发送第一条消息后，助手和设置将固定。</p>
          {(agents.length > 1 || !selected) &&
            agents.map((t) => (
              <label className="assistant-choice" key={role(t)}>
                <input
                  type="radio"
                  name="assistant"
                  checked={!!draft && role(draft) === role(t)}
                  onChange={() =>
                    setDraftRef(
                      preferred(
                        options.filter((o) => role(o) === role(t)),
                        draft,
                      )?.ref,
                    )
                  }
                />
                <span>
                  {agentName(t)}
                  {agents.some(
                    (other) => role(other) !== role(t) && agentName(other) === agentName(t),
                  ) &&
                    t.agent &&
                    ` · ${role(t)}`}
                  <small>{t.agent ? t.agent.description : "日常问答、写作和整理思路"}</small>
                </span>
              </label>
            ))}
          {draft && (
            <>
              <p>
                {draft.model}
                {draft.cloud && ` · 云端 Linux · ${network(draft)}`}
              </p>
              {settings.length > 0 && (
                <details key={role(draft)} className="picker-settings">
                  <summary>高级设置</summary>
                  {settings.map(({ label, value, values, select }) => (
                    <label key={label}>
                      {label}
                      <select
                        aria-label={label}
                        value={value}
                        onChange={(e) => setDraftRef(select(e.target.value)?.ref)}
                      >
                        {values.map((v, i) => (
                          <option value={v} key={v}>
                            {label === "配置版本" ? `版本 ${i + 1} · ${v.slice(0, 8)}` : v}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </details>
              )}
              {draft.cloud && (
                <div className="cloud-notice">
                  执行命令时会向云端发送工作区和文本附件，可能产生沙箱费用。
                  {draft.cloud.allowedDomains && (
                    <p>仅允许访问 {draft.cloud.allowedDomains.join("、")}</p>
                  )}
                </div>
              )}
            </>
          )}
          {draftRef && !draft && <p role="alert">当前版本不可用，请重新选择。</p>}
          <div className="picker-actions">
            <Button variant="outline" onClick={() => dialog.current?.close()}>
              取消
            </Button>
            <Button
              disabled={disabled || !draft}
              onClick={() => {
                if (draft) choose(draft.ref);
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
