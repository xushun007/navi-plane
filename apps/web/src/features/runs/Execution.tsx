import type { Run, Step } from "@navi/protocol/public";
import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  LoaderCircle,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { CopyText } from "../../shared/ui/CopyText";
import { Elapsed } from "./RunProgress";
import { toolLabels, toolTitle } from "./runActivity";
import "./execution.css";

const failures = {
  environment: "环境准备失败，依赖该环境的命令未启动。请核对检查结果及已安装的依赖。",
  environment_unknown: "环境准备结果未确认。请先核对实例和已执行的操作，不要重复安装。",
  not_started: "执行实例未接收任务，本次没有开始执行。请稍后重新发送。",
  token_quota:
    "今日剩余 Token 额度不足，本轮未派发。请在其他执行结算后或北京时间 08:00 额度刷新后重试。",
  turn_limit: "已达到本轮模型调用次数上限。已保留执行记录。",
  event_too_large: "单条响应事件超过传输上限，已保留此前的内容。请尝试分段生成。",
  idle_timeout: "长时间未收到新的生成内容，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  total_timeout: "本轮已达到配置的执行时限，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  parse: "无法解析附件，请检查格式、加密状态及可提取的文字。",
  limit: "文件超出解析限制，请拆分后重试。",
  authorization_revoked: "派发时账号已停用，本轮未开始执行。请联系管理员确认账号状态后重新发送。",
  identity_unavailable: "暂时无法核验执行权限，本轮未开始执行。请联系管理员检查身份配置后重试。",
  unavailable: "没有可用的执行实例，请检查服务和模型配置。",
  external_agent: "外部智能体未返回有效结果。请核对服务状态和本轮执行记录，再决定是否重试。",
  source_unavailable: "指定提交的源码无法核验，本轮未请求模型。请检查公开仓库、提交号和网络。",
  workspace_missing:
    "未找到所需的工作区文件，本轮未请求模型。请联系管理员检查存储挂载或恢复对应版本后再发送。",
  workspace_invalid: "工作区未通过安全校验，本轮未请求模型。请联系管理员核对工作区版本和文件权限。",
  workspace_unavailable: "无法准备工作区，本轮未请求模型。请联系管理员检查存储状态和访问权限。",
  model_auth: "模型服务拒绝访问，请联系管理员核对密钥和模型权限。",
  model_billing: "模型服务报告计费问题，请检查账户余额和额度。",
  model_rate_limit: "模型服务已限流。请稍后再试，重试前先核对已执行的步骤。",
  model_unavailable: "模型服务暂时不可用。请先核对已执行的步骤，再决定是否重试。",
  model_request: "模型服务未接受请求，请检查模型配置、输入长度和附件大小。",
  model: "模型请求失败，请检查模型配置及附件支持情况。",
};
export function failureMessage(code: string) {
  return Object.entries(failures).find(([key]) => key === code)?.[1] ?? "执行失败";
}
function duration(ms: number) {
  if (ms < 1000) return ms > 0 ? `${ms} ms` : "<1 ms";
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
}

function label(step: Step, status: Run["status"], disconnected: boolean) {
  if (step.environment) {
    const { stage, state } = step.environment;
    if (state === "ready") return "已就绪";
    if (state === "unknown") return "结果未确认，请先核对实例";
    if (state === "cancelled") return "已取消，请核对已执行的操作";
    const phase = { check: "检查", prepare: "安装", verify: "复核" }[stage];
    if (state === "failed") return `${phase}失败`;
    if (status !== "RUNNING" || disconnected) return `${phase}结果待确认`;
    return `${phase}中`;
  }
  if (step.approval?.status === "denied" || step.approval?.status === "expired") return "未执行";
  if (step.status === "failed") return "失败";
  if (step.status === "running") {
    if (status !== "RUNNING") return "已中断";
    if (disconnected) return "状态待确认";
    if (step.approval?.status === "pending") return "未执行";
    return step.phase === "preparing" ? "准备参数" : "执行中";
  }
  if (step.tool === "save" && status !== "SUCCEEDED")
    return status === "RUNNING" ? "已暂存" : "未发布";
  return step.characters != null ? `${step.characters.toLocaleString()} 字符` : null;
}

function ToolBlock({
  title,
  text,
  command = false,
  error = false,
}: {
  title: string;
  text: string;
  command?: boolean;
  error?: boolean;
}) {
  const copyable = !text.includes("[已隐藏") && !(command && text.endsWith("[已截断]"));
  return (
    <div className="tool-block" data-error={error || undefined}>
      <div className="tool-heading">
        {title}
        {copyable && <CopyText compact text={text} label={command ? "复制命令" : `复制${title}`} />}
      </div>
      <pre title={title} className={command ? "tool-command" : undefined}>
        {text}
      </pre>
    </div>
  );
}

function ToolDetails({
  step,
  state,
  active,
}: {
  step: Step;
  state: string | null;
  active: boolean;
}) {
  const bash = step.tool === "bash";
  const fields = step.approval?.fields;
  const result = state ?? "成功";
  return (
    <div className="tool-panel">
      {bash && step.command && <ToolBlock title="Shell" text={step.command} command />}
      {!bash && step.name && <ToolBlock title={toolLabels[step.tool]} text={step.name} />}
      {!!fields?.length && <ToolBlock title="参数名" text={fields.join(", ")} />}
      {step.stdout && <ToolBlock title="标准输出" text={step.stdout} />}
      {step.stderr && <ToolBlock title="标准错误" text={step.stderr} error />}
      {bash && !step.stdout && !step.stderr && (
        <div className="tool-empty">
          {active
            ? step.phase === "preparing"
              ? "正在准备命令…"
              : "等待命令结束…"
            : step.exitCode != null
              ? "无输出"
              : "未记录输出"}
        </div>
      )}
      {(!bash || step.exitCode != null || step.status !== "running") && (
        <div className="tool-result">
          {step.exitCode != null && <span>退出码 {step.exitCode}</span>}
          {step.status === "success" && !state && <Check size={14} aria-hidden />}
          {result}
        </div>
      )}
    </div>
  );
}

const changeLabels = { created: "新增", modified: "修改", deleted: "删除" };

function Entry({
  step,
  status,
  disconnected,
}: {
  step: Step;
  status: Run["status"];
  disconnected: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const active = step.status === "running" && status === "RUNNING" && !disconnected;
  const failed = step.status === "failed";
  const bash = step.tool === "bash";
  const Icon = failed
    ? CircleAlert
    : active
      ? LoaderCircle
      : step.status === "success"
        ? bash
          ? Terminal
          : Check
        : CircleDashed;
  const state = label(step, status, disconnected);
  const name =
    bash && step.command
      ? step.command
      : toolTitle(
          step.approval?.status === "pending" && status !== "RUNNING"
            ? { ...step, approval: undefined }
            : step,
        );
  const Title = bash ? "code" : "span";
  return (
    <li data-state={active ? "active" : step.status}>
      <details
        className={bash ? "bash-step" : undefined}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary>
          <Icon size={15} className={active ? "spin" : undefined} aria-hidden />
          {bash && step.command && step.status === "success" && (
            <span className="step-verb">已运行</span>
          )}
          <Title className="step-title">{name}</Title>
          <span className="step-meta">
            {!expanded && step.exitCode != null && step.exitCode !== 0 && (
              <span>退出码 {step.exitCode}</span>
            )}
            {state && (!expanded || (bash && step.status === "running")) && <span>{state}</span>}
            {step.started != null &&
              (active ? (
                <Elapsed compact started={step.started} />
              ) : (
                step.finished != null &&
                step.finished >= step.started && (
                  <span>{duration(step.finished - step.started)}</span>
                )
              ))}
          </span>
          <ChevronRight size={14} aria-hidden />
        </summary>
        {step.planItem && <div className="step-note">计划 · {step.planItem}</div>}
        {expanded && <ToolDetails step={step} state={state} active={active} />}
        {!!step.changes?.length && (
          <section className="step-changes" aria-label="沙箱文件变化">
            {step.changes.map((change) => (
              <span key={change.name} data-change={change.kind}>
                {changeLabels[change.kind]} <code>{change.name}</code>
              </span>
            ))}
            {step.changesTotal != null && step.changesTotal > step.changes.length && (
              <span>共 {step.changesTotal} 项变更</span>
            )}
          </section>
        )}
      </details>
    </li>
  );
}

export function Execution({ run, disconnected }: { run: Run; disconnected: boolean }) {
  const [all, setAll] = useState(false);
  const busy = run.status === "RUNNING";
  const failed = run.steps.filter((step) => step.status === "failed").length;
  const show =
    busy ||
    failed > 0 ||
    run.steps.some((step) => step.tool === "bash" || step.tool === "mcp" || step.tool === "skill");
  const visible = run.steps.filter(
    (step, index) => all || index >= run.steps.length - 4 || step.status !== "success",
  );
  const hidden = run.steps.length - visible.length;
  return (
    <>
      {run.steps.length > 0 && (
        <details className="steps" open={show}>
          <summary>
            执行过程 · {run.steps.length} 步{failed > 0 && <span>{failed} 步失败</span>}
            <ChevronRight size={15} aria-hidden />
          </summary>
          {hidden > 0 && (
            <button type="button" onClick={() => setAll(true)}>
              展开其余 {hidden} 个已完成步骤
            </button>
          )}
          <ol>
            {visible.map((step) => (
              <Entry key={step.id} step={step} status={run.status} disconnected={disconnected} />
            ))}
          </ol>
        </details>
      )}
      {run.failure && <p role="alert">{failureMessage(run.failure)}</p>}
    </>
  );
}
