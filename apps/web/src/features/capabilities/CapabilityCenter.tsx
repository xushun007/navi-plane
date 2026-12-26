import type { Capabilities } from "@navi/protocol/public";
import { Blocks, RefreshCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { agentName, boundTools, type Option, summary, targets } from "../chat/targets";
import { Activity } from "./Activity";
import { PersonalSkills } from "./PersonalSkills";
import "./center.css";

const tabs = ["技能", "MCP 服务", "内置工具", "运行记录"];
const tools: Record<string, string> = {
  save_file: "生成可下载文件。成功完成任务后发布。",
  list_files: "列出当前选中的项目版本中的文件。",
  read_file: "读取选中项目的文件内容。",
  edit_file: "提出项目修改建议，需要用户确认后生效。",
  review_run: "读取本会话已结束任务的摘要和步骤状态。",
  bash: "在绑定的沙箱内执行命令，可修改工作区。网络范围由沙箱策略决定。",
};
function Check({ target, version }: { target: Option; version: string }) {
  const [state, set] = useState("未测试");
  async function check() {
    set("测试中…");
    try {
      const { connected, durationMs, definitionBytes } = await api.checkMcp(target.ref, version);
      set(
        connected
          ? `连接成功 · ${durationMs} ms${definitionBytes ? ` · 工具定义 ${definitionBytes.toLocaleString()} B` : ""}`
          : "连接失败，请检查服务、授权和工具清单",
      );
    } catch {
      set("无法完成测试，请检查运行节点后重试");
    }
  }
  return (
    <div className="cap-line">
      <span role="status">{state}</span>
      <Button variant="outline" disabled={state === "测试中…"} onClick={check}>
        测试连接
      </Button>
    </div>
  );
}

function Catalog({
  target,
  tab,
  config,
  refresh,
}: {
  target: Option;
  tab: number;
  config: Capabilities;
  refresh: () => Promise<void>;
}) {
  const profile = target.agent ?? target.extensions;
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  async function toggle(version: string, enabled: boolean) {
    setPending(version);
    setError("");
    try {
      await api.setSkill(version, enabled);
      await refresh();
    } catch {
      setError("未能确认技能状态，请刷新后重试");
      await refresh();
    } finally {
      setPending("");
    }
  }
  if (tab === 0)
    return (
      <>
        {!target.agent && <PersonalSkills config={config} refresh={refresh} />}
        <p>开关仅影响你使用此版本的会话，从下一次任务生效。已加载的历史内容会保留。</p>
        {error && <p role="alert">{error}</p>}
        {[
          ...(profile?.skills ?? []),
          ...(target.agent ? [] : (config.personalSkills ?? [])).map((r) => r.profile),
        ].map((s) => {
          const enabled = !config.disabledSkills?.includes(s.version);
          return (
            <article key={s.version}>
              <div className="cap-line">
                <strong>/{s.name}</strong>
                <button
                  type="button"
                  role="switch"
                  aria-label={s.name}
                  aria-checked={enabled}
                  disabled={!!pending}
                  onClick={() => toggle(s.version, !enabled)}
                >
                  {pending === s.version ? "保存中…" : enabled ? "已启用" : "已停用"}
                </button>
              </div>
              <p>{s.description}</p>
              <details>
                <summary>版本 {s.version.slice(0, 8)}</summary>
                <code>{s.version}</code>
              </details>
            </article>
          );
        })}
        {!profile?.skills?.length && (target.agent || !config.personalSkills?.length) && (
          <p>当前配置没有绑定技能</p>
        )}
      </>
    );
  if (tab === 1)
    return (
      <>
        <p>手动测试一个匹配节点的连接和工具清单。测试不会调用业务工具。</p>
        {profile?.mcp?.map((s) => (
          <article key={s.version}>
            <strong>{s.name}</strong>
            <p>
              可用 {s.tools.length} 个工具{s.toolSearch && " · 按需加载"}
            </p>
            <div className="cap-tools">
              {s.tools.map((name) => (
                <code key={name}>
                  {name}
                  {s.requireApproval?.includes(name) && " · 逐次确认"}
                </code>
              ))}
            </div>
            <details>
              <summary>版本 {s.version.slice(0, 8)}</summary>
              <code>{s.version}</code>
            </details>
            <Check target={target} version={s.version} />
          </article>
        )) ?? <p>当前配置没有绑定 MCP 服务</p>}
      </>
    );
  const names = new Set([...boundTools(target, true, false), ...boundTools(target, true, true)]);
  return (
    <>
      <p>当前配置 · {summary(target)}。项目工具仅在选中项目时可用。</p>
      {names.size ? (
        [...names].map((name) => (
          <article key={name}>
            <strong>{name}</strong>
            <p>{tools[name]}</p>
          </article>
        ))
      ) : (
        <p>当前配置没有内置工具</p>
      )}
    </>
  );
}

export function CapabilityCenter({
  config,
  refresh,
}: {
  config: Capabilities;
  refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(0);
  const [ref, select] = useState("");
  const options = targets(config);
  const current = ref ? options.find((t) => t.ref === ref) : options[0];
  return (
    <>
      <Button
        className="cap-open"
        variant="ghost"
        onClick={() => {
          select(options[0]?.ref ?? "");
          setTab(0);
          setOpen(true);
          dialog.current?.showModal();
          refresh();
        }}
      >
        <Blocks size={17} />
        能力中心
      </Button>
      {createPortal(
        <dialog
          ref={dialog}
          className="cap-center"
          aria-label="能力中心"
          onClose={() => setOpen(false)}
        >
          <div className="cap-line">
            <h2>能力中心</h2>
            <Button
              variant="ghost"
              aria-label="关闭能力中心"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </Button>
          </div>
          <div className="cap-tabs">
            {tabs.map((t, i) => (
              <button type="button" key={t} aria-pressed={i === tab} onClick={() => setTab(i)}>
                {t}
              </button>
            ))}
          </div>
          {open &&
            (tab === 3 ? (
              <Activity />
            ) : (
              <>
                <div className="cap-line">
                  <select
                    aria-label="查看能力配置"
                    value={current?.ref ?? ""}
                    onChange={(e) => select(e.target.value)}
                  >
                    {!current && (
                      <option value="" disabled>
                        配置不可用
                      </option>
                    )}
                    {options.map((t) => (
                      <option key={t.ref} value={t.ref}>
                        {agentName(t)} · {summary(t)} · {t.ref.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                  <Button aria-label="刷新能力配置" variant="ghost" onClick={refresh}>
                    <RefreshCw size={16} />
                  </Button>
                </div>
                {current ? (
                  <Catalog
                    key={current.ref}
                    config={config}
                    refresh={refresh}
                    target={current}
                    tab={tab}
                  />
                ) : (
                  <p>暂无可用配置，请检查服务或选择其他配置。</p>
                )}
              </>
            ))}
        </dialog>,
        document.body,
      )}
    </>
  );
}
