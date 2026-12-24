import { AssistantRuntimeProvider, ComposerPrimitive, ThreadPrimitive } from "@assistant-ui/react";
import { type Target, totalTokens } from "@navi/protocol";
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
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "./Button";
import { ContextDetails } from "./ContextReport";
import { FilePicker, PendingFiles } from "./Files";
import { Message } from "./Message";
import { Hero } from "./Plane";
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
  configured: Target;
  id: string;
  pendingId: string;
  details: boolean;
  onSent: (id: string) => void;
}
export function Chat({ id, pendingId, details, onSent, target, configured }: Props) {
  const [useSdk, choose] = useState(false);
  const selected = id ? target : useSdk ? configured : null;
  const sdk = id ? Boolean(target) : useSdk;
  const name = sdk ? (selected?.model ?? "Claude Agent SDK") : "演示 Agent";
  const available =
    (!id || target !== undefined) &&
    (!sdk || Boolean(selected && selected.ref === configured?.ref));
  const info = !sdk
    ? "本地演示模式 · 上传文件可提取文字并下载"
    : available
      ? id
        ? "AI 生成的内容可能有误，请核实重要信息。"
        : "发送消息将使用已配置的模型 API 额度"
      : configured
        ? "模型配置已变更，请新建会话"
        : "请在根目录 .env 配置 MODEL_BASE_URL、MODEL_API_KEY 和 MODEL_NAME";
  const { recover, rate, runtime, runs, latest, running, pending, error } = useChat(
    id,
    pendingId,
    selected?.ref ?? null,
    available,
    onSent,
  );
  const empty = !latest;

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
                  {latest.status === "RUNNING" && !latest.runtimeId
                    ? "等待分配实例"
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
                      userRun={
                        message.role === "user" ? byId.get(message.id.slice(0, -5)) : undefined
                      }
                      rate={rate}
                      onRecover={
                        message.id === latest?.id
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
          {error && <p role="alert">{error}</p>}
          <ComposerPrimitive.AttachmentDropzone>
            <ComposerPrimitive.Root className="composer">
              <PendingFiles />
              <ComposerPrimitive.Input
                ref={input}
                placeholder={empty ? "给 Navi 发送消息…" : "继续对话…"}
                aria-label="输入消息"
                title="Enter 发送，Shift + Enter 换行"
                submitMode="enter"
                unstable_insertNewlineOnTouchEnter
                minRows={empty ? 2 : 1}
                maxRows={8}
                maxLength={1000}
                autoFocus={window.matchMedia("(pointer:fine)").matches}
              />
              <div className="toolbar">
                <FilePicker />
                <Box size={16} />
                {id ? (
                  name
                ) : (
                  <select
                    aria-label="选择模型"
                    value={useSdk ? "sdk" : "fake"}
                    disabled={pending}
                    onChange={(e) => choose(e.target.value === "sdk")}
                  >
                    <option value="fake">演示 Agent</option>
                    <option value="sdk">{configured?.model ?? "Claude Agent SDK"}</option>
                  </select>
                )}
                {running ? (
                  <ComposerPrimitive.Cancel aria-label="停止">
                    <Square size={14} fill="currentColor" />
                  </ComposerPrimitive.Cancel>
                ) : (
                  <ComposerPrimitive.Send aria-label="发送">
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
        <footer>{info}</footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
