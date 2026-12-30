import { AssistantRuntimeProvider, ComposerPrimitive, ThreadPrimitive } from "@assistant-ui/react";
import {
  type Capabilities,
  externalHarness,
  harnessCapabilities,
  matchesTarget,
  type Target,
  totalTokens,
} from "@navi/protocol/public";
import { ArrowDown, ArrowUp, Box, Code2, ListChecks, NotebookPen, Square } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { Contributions } from "../../shared/ui/Contributions";
import { Hero } from "../../shared/ui/Plane";
import { ArtifactInput, useArtifactDraft } from "../artifacts/ArtifactDraft";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import { PendingFiles } from "../attachments/Files";
import { ProjectPicker } from "../project-context/ProjectPicker";
import { ContextDetails } from "../runs/ContextReport";
import { runActivity } from "../runs/runActivity";
import { AgentCapabilities } from "./AgentCapabilities";
import { AgentPicker } from "./AgentPicker";
import { Approvals } from "./Approvals";
import { attachmentSources } from "./contributions";
import { Message } from "./Message";
import { SkillSuggestions } from "./SkillSuggestions";
import { SteerButton, useSteering } from "./Steering";
import {
  agentName,
  capabilitySummary,
  effectiveTarget,
  harness,
  preferred,
  role,
  summary,
  targets,
} from "./targets";
import { labels, useChat } from "./useChat";

const prompts = [
  {
    icon: ListChecks,
    label: "拆解任务",
    text: "请先问清我的目标和限制，再把任务拆成可执行的步骤，为每一步列出验收标准。",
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
  listedRun?: string;
  onDisplayed?: (sessionId: string, runId: string) => void;
  delivery?: { runId: string };
  target?: Target;
  configured: Capabilities;
  pinned?: Capabilities["personalSkills"];
  id: string;
  pendingId: string;
  boundProjectId?: string;
  details: boolean;
  onSent: (id: string) => void;
}
export function Chat({
  listedRun,
  onDisplayed,
  delivery,
  id,
  pendingId,
  boundProjectId,
  details,
  onSent,
  target,
  configured,
  pinned,
}: Props) {
  const options = useMemo(() => targets(configured), [configured]);
  const [projectId, setProjectId] = useState<string>();
  const [choice, choose] = useState<string>();
  const defaults = options.filter((t) => !role(t));
  const initial = preferred(defaults.length ? defaults : options);
  // Pin even the initial choice. A refresh must never redirect a draft to another provider.
  useEffect(() => {
    if (!id && !choice && initial) choose(initial.ref);
  }, [choice, initial, id]);
  const bound = id ? target : choice ? options.find((t) => t.ref === choice) : initial;
  const selected = bound
    ? effectiveTarget(bound, configured.disabledSkills, id ? pinned : configured.personalSkills)
    : bound;
  const legacy = Boolean(id && target === null);
  const name = selected ? (selected.agent?.name ?? selected.model) : legacy ? "离线会话" : "加载中";
  const available =
    legacy ||
    Boolean(
      bound &&
        (options.some((t) => matchesTarget(t, bound)) ||
          (id && configured.continuations?.some((t) => matchesTarget(t, bound)))),
    );
  const taskOnly = selected?.harness === externalHarness;
  const info = taskOnly
    ? "外部任务记录 · 请在任务中心发起下一轮"
    : !available
      ? id
        ? "当前版本不可用，请等待服务恢复或新建会话"
        : !options.length
          ? "暂无可用模型，请检查服务连接和模型配置"
          : "当前版本不可用，请重新选择"
      : legacy
        ? "此会话使用原有离线环境"
        : selected?.cloud && !id
          ? "执行命令会向云端发送工作区和文本附件，可能产生模型与沙箱费用。"
          : id
            ? "AI 生成的内容可能有误，请核实重要信息。"
            : `发送消息将使用 ${selected?.model} 的 API 额度`;
  const draft = useArtifactDraft();
  const { recover, rate, runtime, runs, latest, running, pending, error, disconnected } = useChat(
    id,
    pendingId,
    selected?.ref ?? null,
    available && !draft.blocked,
    onSent,
    draft,
    projectId,
  );
  const result =
    onDisplayed && latest && latest.id === listedRun && !running ? latest.id : undefined;
  const viewed = useEffectEvent(() => {
    if (result && document.visibilityState === "visible" && !document.querySelector("dialog:modal"))
      onDisplayed?.(id, result);
  });
  useEffect(() => {
    if (!result) return;
    viewed();
    document.addEventListener("visibilitychange", viewed);
    document.addEventListener("close", viewed, true);
    return () => {
      document.removeEventListener("visibilitychange", viewed);
      document.removeEventListener("close", viewed, true);
    };
  }, [result]);
  const { sync, syncBash, workspace } = useArtifactPanel();
  useEffect(() => {
    if (!workspace) return;
    function protectDraft(event: BeforeUnloadEvent) {
      const { text, attachments } = runtime.thread.composer.getState();
      if (text || attachments.length || draft.reference) event.preventDefault();
    }
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [workspace, runtime, draft.reference]);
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
  const project = Boolean(
    running ? latest?.artifact?.projectVersion : draft.reference?.artifact.projectVersion,
  );
  const steering = useSteering(
    runtime.thread.composer,
    latest,
    harnessCapabilities(selected).steering,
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
        {id && details && (
          <section id="execution-info" className="details">
            <strong>执行详情</strong>
            {selected && (
              <AgentCapabilities
                target={selected}
                history={runs.some((run) => run.status !== "RUNNING")}
                project={project}
              />
            )}
            {latest ? (
              <>
                <p>
                  {latest.status === "RUNNING"
                    ? runActivity(latest, disconnected)
                    : labels[latest.status]}{" "}
                  ·{" "}
                  {selected
                    ? `${agentName(selected)} · ${harness(selected)} · ${summary(selected)}`
                    : name}
                </p>
                {selected?.cloud?.allowedDomains && (
                  <p>允许访问 {selected.cloud.allowedDomains.join("、")}</p>
                )}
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
            <h1>今天想完成什么？</h1>
            {!available && <p>{info}</p>}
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
                      delivery={delivery?.runId === message.id ? delivery : undefined}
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
          {selected &&
            (id ? selected.agent || selected.extensions || selected.sandbox : selected.cloud) && (
              <div className="agent-info">
                <span>
                  {summary(selected)}
                  {id && capabilitySummary(selected, project)}
                </span>
              </div>
            )}
          {id && <ArtifactInput draft={draft} busy={pending || Boolean(running) || !available} />}
          {error && <p role="alert">{error}</p>}
          {latest?.status === "RUNNING" && <Approvals run={latest} disconnected={disconnected} />}
          {steering.notice}
          <ComposerPrimitive.AttachmentDropzone disabled={steering.active || taskOnly}>
            <ComposerPrimitive.Root className="composer">
              <PendingFiles />
              {selected && available && !pending && !steering.active && !running && (
                <SkillSuggestions target={selected} focus={() => input.current?.focus()} />
              )}
              <ComposerPrimitive.Input
                ref={input}
                addAttachmentOnPaste={!steering.active}
                cancelOnEscape={!steering.active}
                readOnly={steering.busy || taskOnly}
                onKeyDown={steering.keyDown}
                placeholder={
                  taskOnly
                    ? "请在任务中心继续"
                    : steering.active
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
                {!taskOnly && !steering.active && (
                  <Contributions
                    key={id}
                    items={attachmentSources}
                    context={{
                      addFile: (file: File) => runtime.thread.composer.addAttachment(file),
                    }}
                  />
                )}
                <Box className="agent-icon" size={16} />
                {id ? (
                  <span className="agent-name" title={name}>
                    {name}
                  </span>
                ) : (
                  <AgentPicker
                    options={options}
                    selected={selected ?? undefined}
                    disabled={pending}
                    choose={choose}
                  />
                )}
                {id ? (
                  <ProjectPicker id={boundProjectId} />
                ) : (
                  <ProjectPicker id={projectId} onChange={setProjectId} disabled={pending} />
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
                  <ComposerPrimitive.Send aria-label="发送" disabled={steering.busy || taskOnly}>
                    <ArrowUp size={20} />
                  </ComposerPrimitive.Send>
                )}
              </div>
            </ComposerPrimitive.Root>
          </ComposerPrimitive.AttachmentDropzone>
          {empty && available && !legacy && (
            <div className="examples">
              {prompts.map(({ icon: Icon, label, text }) => (
                <Button
                  key={label}
                  variant="outline"
                  disabled={pending || !available}
                  onClick={() => {
                    runtime.thread.composer.setText(text);
                    input.current?.focus();
                  }}
                >
                  <Icon size={16} />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
        {(!empty || available) && (
          <footer>
            {steering.active ? "追加文字不停止任务，模型可能在后续步骤中处理。" : info}
          </footer>
        )}
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
