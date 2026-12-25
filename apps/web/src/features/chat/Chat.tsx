import { AssistantRuntimeProvider, ComposerPrimitive, ThreadPrimitive } from "@assistant-ui/react";
import { type Capabilities, matchesTarget, type Target, totalTokens } from "@navi/protocol/public";
import {
  ArrowDown,
  ArrowUp,
  Box,
  Calculator,
  CaseSensitive,
  Code2,
  Hand,
  Map as MapIcon,
  NotebookPen,
  Square,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { Hero } from "../../shared/ui/Plane";
import { ArtifactInput, useArtifactDraft } from "../artifacts/ArtifactDraft";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import { FilePicker, PendingFiles } from "../attachments/Files";
import { ContextDetails } from "../runs/ContextReport";
import { runActivity } from "../runs/RunProgress";
import { Message } from "./Message";
import { SteerButton, useSteering } from "./Steering";
import { labels, useChat } from "./useChat";

const examples = [
  { icon: Calculator, label: "计算 24 × 7", text: "计算 24 × 7" },
  { icon: CaseSensitive, label: "反转字符串", text: "反转 Navi Plane" },
  { icon: Hand, label: "打个招呼", text: "你好，Navi！" },
];
const prompts = [
  {
    icon: MapIcon,
    label: "规划行程",
    text: "帮我规划一份两天一夜的南京旅行路线，按时间段列出交通和景点。",
  },
  {
    icon: NotebookPen,
    label: "整理思路",
    text: "请用三个简短的问题，帮我理清一个新项目的目标和优先级。",
  },
  {
    icon: Code2,
    label: "解释代码",
    text: "用一个 TypeScript 示例解释 async 和 await 的工作方式。",
  },
];
interface Props {
  target?: Target;
  configured: Capabilities;
  id: string;
  pendingId: string;
  details: boolean;
  onSent: (id: string) => void;
}
export function Chat({ id, pendingId, details, onSent, target, configured }: Props) {
  const [choice, choose] = useState("fake");
  const { target: defaultModel, agents = [] } = configured;
  const defaults = configured.defaults ?? (defaultModel ? [defaultModel] : []);
  const options: NonNullable<Target>[] = [...defaults, ...agents];
  const selected = id ? target : options.find((option) => option.ref === choice);
  const cloudLabel = selected?.cloud
    ? `云端 Linux · ${selected.cloud.storage ? "AgenticFS /mnt/data · " : ""}${selected.cloud.allowedDomains ? `限定出站 · ${selected.cloud.allowedDomains.join(", ")}` : selected.cloud.allowInternet ? "允许公网访问" : "已禁用公网访问"}`
    : undefined;
  const sdk = id ? Boolean(target) : choice !== "fake";
  const name = sdk
    ? (selected?.agent?.name ?? selected?.model ?? "Claude Agent SDK")
    : "演示 Agent";
  const available =
    (!id || target !== undefined) &&
    (!sdk || options.some((option) => selected && matchesTarget(option, selected)));
  const info = !sdk
    ? "本地演示模式 · 上传文件可提取文字并下载"
    : available
      ? selected?.cloud && !id
        ? "运行命令时会向云端发送工作区和文本附件，可能产生模型与沙箱费用。"
        : id
          ? "AI 生成的内容可能有误，请核实重要信息。"
          : "发送消息将使用已配置的模型 API 额度"
      : choice === "sdk" && !id
        ? "请在根目录 .env 配置 MODEL_BASE_URL、MODEL_API_KEY 和 MODEL_NAME"
        : id
          ? "当前版本不可用，请等待服务恢复或新建会话"
          : "当前版本不可用，请重新选择";
  const draft = useArtifactDraft();
  const { recover, rate, runtime, runs, latest, running, pending, error, disconnected } = useChat(
    id,
    pendingId,
    selected?.ref ?? null,
    available && !draft.blocked,
    onSent,
    draft,
  );
  const { sync, syncBash } = useArtifactPanel();
  const cloud = !!selected?.cloud;
  const lastBash = latest?.steps.findLast(
    (step) => step.tool === "bash" && step.status === "success",
  )?.id;
  useEffect(() => {
    if (id && cloud && lastBash) syncBash({ session: id, step: lastBash });
  }, [id, cloud, lastBash, syncBash]);
  const shellSteps = latest?.steps.filter(
    (step) => step.tool === "bash" && step.status !== "running",
  ).length;
  useEffect(() => {
    sync([id, latest?.id, latest?.status, shellSteps, disconnected].join("/"));
  }, [sync, id, latest?.id, latest?.status, shellSteps, disconnected]);
  const empty = !latest;
  const steering = useSteering(
    runtime.thread.composer,
    latest,
    sdk,
    available && !disconnected && !pending,
  );

  const input = useRef<HTMLTextAreaElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!latest?.id) return;
    const users = viewport.current?.querySelectorAll<HTMLElement>(".user");
    const last = users?.[users.length - 1];
    if (last && viewport.current) viewport.current.scrollTop = last.offsetTop - 28;
  }, [latest?.id]);
  const byId = useMemo(() => new Map(runs.map((run) => [run.id, run])), [runs]);
  if (id && empty && pending)
    return (
      <div className="loading" role="status">
        正在加载会话…
      </div>
    );
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={empty ? "thread empty" : "thread"}>
        {details && (
          <section id="execution-info" className="details">
            <strong>执行详情</strong>
            {latest ? (
              <>
                <p>
                  {latest.status === "RUNNING"
                    ? runActivity(latest, disconnected)
                    : labels[latest.status]}{" "}
                  · {sdk ? `${name} · Claude Agent SDK` : "Fake Harness"}
                </p>
                {latest.finished && (
                  <p>总耗时 {((latest.finished - latest.started) / 1000).toFixed(2)} 秒</p>
                )}
                {runs.some((r) => r.usage) && (
                  <p>
                    会话累计（已记录）{" "}
                    {runs
                      .reduce((sum, r) => sum + (r.usage ? totalTokens(r.usage) : 0), 0)
                      .toLocaleString()}{" "}
                    tokens
                  </p>
                )}
                {latest.context && <ContextDetails report={latest.context} />}
                Session ID<code>{id}</code>Run ID
                <code>{latest.id}</code>
                {latest.trace && (
                  <>
                    Trace ID<code>{latest.trace.id}</code>
                    <a
                      className="trace-link"
                      href={`/v1/runs/${latest.id}/trace`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      在 Langfuse 中查看 ↗
                    </a>
                  </>
                )}
                {latest.runtimeId && (
                  <>
                    Runtime ID<code>{latest.runtimeId}</code>
                  </>
                )}
              </>
            ) : (
              <p>发送消息后可查看本次执行状态和 ID。</p>
            )}
          </section>
        )}
        {empty ? (
          <div className="intro">
            <Hero />
            <h1>
              你好，我是 <b>Navi</b>
            </h1>
            <p>发送一条消息，或选择下方示例开始体验</p>
          </div>
        ) : (
          <div className="history">
            <ThreadPrimitive.Viewport
              className="viewport"
              ref={viewport}
              turnAnchor="top"
              scrollToBottomOnInitialize={false}
              scrollToBottomOnThreadSwitch={false}
              autoScroll={Boolean(running)}
            >
              <div className="column">
                <ThreadPrimitive.Messages>
                  {({ message }) => (
                    <Message
                      run={byId.get(message.id)}
                      disconnected={disconnected && running === message.id}
                      userRun={
                        message.role === "user" ? byId.get(message.id.slice(0, -5)) : undefined
                      }
                      rate={rate}
                      onRecover={
                        !draft.reference && message.id === latest?.id
                          ? () => {
                              recover();
                              if (latest.status !== "INTERRUPTED") input.current?.focus();
                            }
                          : undefined
                      }
                    />
                  )}
                </ThreadPrimitive.Messages>
              </div>
            </ThreadPrimitive.Viewport>
            <ThreadPrimitive.ScrollToBottom
              className="scroll-down"
              aria-label="跳到最新消息"
              behavior="smooth"
            >
              <ArrowDown size={17} />
            </ThreadPrimitive.ScrollToBottom>
          </div>
        )}
        <div className="column dock">
          {selected && !selected.agent && selected.sandbox && available && (
            <div className="agent-info">
              <span>{cloudLabel ?? "会话沙箱 · Bash · Python · JavaScript · 文件生成"}</span>
            </div>
          )}
          {selected?.agent && (
            <div className="agent-info">
              {selected.agent.description && !id && <span>{selected.agent.description}</span>}
              <span>
                {selected.model} ·{" "}
                {selected.agent.tools
                  .map((tool) => (tool === "bash" ? (cloudLabel ?? "虚拟 Bash") : "可生成文件"))
                  .join("、") || "仅文本回复"}{" "}
                · 版本 {selected.ref.slice(0, 8)}
              </span>
            </div>
          )}
          {id && <ArtifactInput draft={draft} busy={pending || Boolean(running) || !available} />}
          {error && <p role="alert">{error}</p>}
          {steering.notice}
          <ComposerPrimitive.AttachmentDropzone disabled={steering.active}>
            <ComposerPrimitive.Root className="composer">
              <PendingFiles />
              <ComposerPrimitive.Input
                ref={input}
                addAttachmentOnPaste={!steering.active}
                cancelOnEscape={!steering.active}
                readOnly={steering.busy}
                onKeyDown={steering.keyDown}
                placeholder={
                  steering.active
                    ? "追加指令，调整当前任务…"
                    : empty
                      ? "给 Navi 发送消息…"
                      : "继续对话…"
                }
                aria-label={steering.active ? "追加指令" : "输入消息"}
                title="Enter 发送，Shift + Enter 换行"
                submitMode={steering.active || steering.busy ? "none" : "enter"}
                unstable_insertNewlineOnTouchEnter
                minRows={empty ? 2 : 1}
                maxRows={8}
                maxLength={1000}
                autoFocus={window.matchMedia("(pointer:fine)").matches}
              />
              <div className="toolbar">
                {!steering.active && <FilePicker />}
                <Box size={16} />
                {id ? (
                  <span className="agent-name" title={name}>
                    {name}
                  </span>
                ) : (
                  <select
                    aria-label="选择模型"
                    value={choice}
                    disabled={pending}
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="fake">演示 Agent</option>
                    {defaults.length
                      ? defaults.map((model) => (
                          <option value={model.ref} key={model.ref}>
                            {model.model}
                            {model.cloud?.storage && " · AgenticFS"}
                            {model.cloud
                              ? model.cloud.allowedDomains
                                ? " · 云端 Linux · 限定联网"
                                : " · 云端 Linux"
                              : model.sandbox
                                ? " · Bash"
                                : ""}
                          </option>
                        ))
                      : !agents.length && <option value="sdk">Claude Agent SDK</option>}
                    {agents.length > 0 && (
                      <optgroup label="Agent">
                        {agents.map(({ ref, agent, cloud }) => (
                          <option value={ref} key={ref}>
                            {agent.name} · {agent.id}
                            {cloud?.storage && " · AgenticFS"}
                            {cloud &&
                              (cloud.allowedDomains ? " · 云端 Linux · 限定联网" : " · 云端 Linux")}
                            {agents.some((a) => a.agent.id === agent.id && a.ref !== ref)
                              ? ` · ${ref.slice(0, 8)}`
                              : ""}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {sdk && !selected && (choice !== "sdk" || options.length > 0) && (
                      <option value={choice} disabled>
                        当前版本不可用
                      </option>
                    )}
                  </select>
                )}
                {steering.active && (
                  <SteerButton
                    disabled={!steering.enabled}
                    busy={steering.busy}
                    onSend={steering.send}
                  />
                )}
                {running ? (
                  <ComposerPrimitive.Cancel aria-label="停止">
                    <Square size={14} fill="currentColor" />
                  </ComposerPrimitive.Cancel>
                ) : (
                  <ComposerPrimitive.Send aria-label="发送" disabled={steering.busy}>
                    <ArrowUp size={20} />
                  </ComposerPrimitive.Send>
                )}
              </div>
            </ComposerPrimitive.Root>
          </ComposerPrimitive.AttachmentDropzone>
          {empty && (
            <div className="examples">
              {(sdk ? prompts : examples).map(({ icon: Icon, label, text }) => (
                <Button
                  key={label}
                  variant="outline"
                  disabled={pending || !available}
                  onClick={() => {
                    runtime.thread.composer.setText(text);
                    runtime.thread.composer.send();
                  }}
                >
                  <Icon size={16} />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
        <footer>{steering.active ? "追加文字不停止任务，模型可能在后续步骤中处理。" : info}</footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
