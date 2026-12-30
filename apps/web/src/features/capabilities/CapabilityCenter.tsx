import { type Capabilities, harnessCapabilities } from "@navi/protocol/public";
import { Blocks, RefreshCw, X } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import {
  agentName,
  boundTools,
  effectiveTarget,
  interactionSummary,
  type Option,
  summary,
  targets,
} from "../chat/targets";
import { McpService } from "./McpService";
import { PersonalSkills } from "./PersonalSkills";
import { RegistrySearch } from "./RegistrySearch";
import "./center.css";

const tabs = ["技能", "MCP 服务", "内置工具"];
const tools: Record<string, string> = {
  TodoWrite: "记录与更新本轮任务计划。",
  ToolSearch: "按需查找 MCP 工具。调用时仍按各工具的确认策略执行。",
  Skill: "按需加载已启用的绑定技能。",
  read_asset: "仅在本轮手动选中含资源的个人技能时，读取该技能包内的资源。",
  save_file: "生成可下载文件。成功完成任务后发布。",
  list_files: "列出当前选中的项目版本中的文件。",
  read_file: "读取选中项目的文件内容。",
  edit_file: "提出项目修改建议，需要用户确认后生效。",
  review_run: "读取本会话已结束任务的摘要和步骤状态。",
  bash: "在绑定的沙箱内执行命令，可修改工作区。网络范围由沙箱策略决定。",
};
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
  if (tab === 0) {
    const skills = [
      ...(profile?.skills ?? []),
      ...(target.agent ? [] : (config.personalSkills ?? [])).map((r) => r.profile),
    ];
    return (
      <>
        {!target.agent && <PersonalSkills config={config} refresh={refresh} />}
        {skills.length > 0 && <p>下次执行生效，使用同一版本的助手共享此设置。</p>}
        {error && <p role="alert">{error}</p>}
        {skills.map((s) => {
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
        {!skills.length && (
          <p>
            {target.agent
              ? "这个助手没有配置技能。"
              : "安装后，新建通用助手会话，输入 / 选择个人技能。"}
          </p>
        )}
      </>
    );
  }
  if (tab === 1)
    return (
      <>
        {config.registrySearch && <RegistrySearch />}
        {!!profile?.mcp?.length && <p>只检查连接和工具清单，不执行业务操作。</p>}
        {profile?.mcp?.length ? (
          profile.mcp.map((s) => (
            <McpService
              key={target.ref + s.version}
              service={s}
              targetRef={target.ref}
              search={!!profile.mcp?.some((binding) => binding.toolSearch)}
            />
          ))
        ) : (
          <p>MCP 服务让助手调用外部工具。这个助手还没有绑定服务。</p>
        )}
      </>
    );
  const names = new Set([...boundTools(target, true, false), ...boundTools(target, true, true)]);
  const interactions = interactionSummary(target);
  if (harnessCapabilities(target).sdkTools) {
    names.add("TodoWrite");
    if (profile?.mcp?.some((s) => s.toolSearch)) names.add("ToolSearch");
    if (profile?.skills?.some((s) => !config.disabledSkills?.includes(s.version)))
      names.add("Skill");
    const effective = effectiveTarget(target, config.disabledSkills, config.personalSkills);
    if (effective.personalSkills?.some((r) => r.hasAssets)) names.add("read_asset");
  }
  return (
    <>
      <p>
        当前配置 · {summary(target)}
        {names.has("save_file") && "。选中项目后，项目工具将替代文件生成工具"}
        {names.has("review_run") && "。本会话有已结束的任务后可回顾历史"}。
      </p>
      {interactions && <p>引擎支持 · {interactions}</p>}
      {names.size ? (
        [...names].map((name) => (
          <article className="builtin" key={name}>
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
  sessionRef,
  config,
  refresh,
}: {
  sessionRef?: string;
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
          select(options.find((t) => t.ref === sessionRef)?.ref ?? options[0]?.ref ?? "");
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
          {!options.length ? (
            <div className="cap-content cap-empty">
              <strong>暂无可用助手</strong>
              <p>请检查模型配置和服务连接，然后刷新。</p>
              <Button variant="outline" onClick={refresh}>
                <RefreshCw size={16} />
                刷新能力配置
              </Button>
            </div>
          ) : (
            <>
              <div className="center-tabs">
                {tabs.map((t, i) => (
                  <button type="button" key={t} aria-pressed={i === tab} onClick={() => setTab(i)}>
                    {t}
                  </button>
                ))}
              </div>
              {open && (
                <>
                  <div className="cap-line cap-config">
                    <select
                      aria-label="查看能力配置"
                      value={current?.ref ?? ""}
                      onChange={(e) => select(e.target.value)}
                    >
                      {!current && (
                        <option value="" disabled>
                          请选择助手
                        </option>
                      )}
                      {options.map((t) => (
                        <option key={t.ref} value={t.ref}>
                          {agentName(t)} · {summary(t)}
                          {options.some(
                            (other) =>
                              other.ref !== t.ref &&
                              agentName(other) === agentName(t) &&
                              summary(other) === summary(t),
                          )
                            ? ` · ${t.ref.slice(0, 8)}`
                            : ""}
                        </option>
                      ))}
                    </select>
                    <Button
                      aria-label="刷新能力配置"
                      title="刷新能力配置"
                      variant="ghost"
                      onClick={refresh}
                    >
                      <RefreshCw size={16} />
                    </Button>
                  </div>
                  <div className="cap-content" key={tab}>
                    {current ? (
                      <Catalog
                        key={current.ref}
                        config={config}
                        refresh={refresh}
                        target={current}
                        tab={tab}
                      />
                    ) : (
                      <p>原助手已不可用，请在上方选择其他助手。</p>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
