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
import { toolTitle } from "./runActivity";
import "./execution.css";

const failures = {
  environment: "环境准备失败，依赖该环境的命令未启动。请核对检查结果及已安装的依赖。",
  environment_unknown: "环境准备结果未确认。请先核对实例和已执行的操作，不要重复安装。",
  not_started: "执行实例未接收任务，本次没有开始执行。请稍后重新发送。",
  turn_limit: "已达到本轮模型调用次数上限。已保留执行记录。",
  event_too_large: "单条响应事件超过传输上限，已保留此前的内容。请尝试分段生成。",
  idle_timeout: "长时间未收到新的生成内容，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  total_timeout: "本轮已达到配置的执行时限，已保留你的问题和已收到的输出。可以发送“继续”接着处理。",
  parse: "无法解析附件，请检查格式、加密状态及可提取的文字。",
  limit: "文件超出解析限制，请拆分后重试。",
  unavailable: "没有可用的执行实例，请检查服务和模型配置。",
  workspace_missing:
    "未找到所需的工作区文件，本轮未请求模型。请联系管理员检查存储挂载或恢复对应版本后再发送。",
  workspace_invalid: "工作区未通过安全校验，本轮未请求模型。请联系管理员核对工作区版本和文件权限。",
  workspace_unavailable: "无法准备工作区，本轮未请求模型。请联系管理员检查存储状态和访问权限。",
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
      <details className={bash ? "bash-step" : undefined}>
        <summary>
          <Icon size={15} className={active ? "spin" : undefined} aria-hidden />
          {bash && step.command && step.status === "success" && (
            <span className="step-verb">已运行</span>
          )}
          <Title className="step-title">{name}</Title>
          <span className="step-meta">
            {step.exitCode != null && step.exitCode !== 0 && <span>退出码 {step.exitCode}</span>}
            {state && <span>{state}</span>}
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
        {step.exitCode === 0 && <div className="step-note">退出码 0</div>}
        {step.planItem && <div className="step-note">计划 · {step.planItem}</div>}
        {bash && (
          <>
            {step.command &&
              !step.command.includes("[已隐藏") &&
              !step.command.endsWith("[已截断]") && (
                <CopyText text={step.command} label="复制命令" />
              )}
            {step.stdout && <pre title="标准输出">{step.stdout}</pre>}
            {step.stderr && <pre title="标准错误">{step.stderr}</pre>}
            {!step.stdout && !step.stderr && (
              <div className="step-note">
                {active ? "等待命令结束…" : step.exitCode != null ? "无输出" : "未记录输出"}
              </div>
            )}
          </>
        )}
        {!bash && failed && step.stderr && <div className="step-note">{step.stderr}</div>}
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
