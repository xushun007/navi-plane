import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
} from "@assistant-ui/react";
import { ArrowUp, Box, Calculator, CaseSensitive, CheckCircle2, Hand, Square } from "lucide-react";
import { Button } from "./Button";
import { Hero, Plane } from "./Plane";
import { labels, useChat } from "./useChat";

const examples = [
  { icon: Calculator, label: "计算 24 × 7", text: "计算 24 × 7" },
  { icon: CaseSensitive, label: "反转字符串", text: "反转 Navi Plane" },
  { icon: Hand, label: "打个招呼", text: "你好，Navi！" },
];
interface Props {
  id: string;
  details: boolean;
  onSent: (id: string) => void;
}
export function Chat({ id, details, onSent }: Props) {
  const { runtime, runs, latest, running, pending, error, send } = useChat(id, onSent);
  const empty = !latest;
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={empty ? "thread empty" : "thread"}>
        {details && (
          <section className="details">
            <strong>执行详情</strong>
            {latest ? (
              <>
                <p>{labels[latest.status]} · Fake Harness</p>Session ID<code>{id}</code>Run ID
                <code>{latest.id}</code>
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
          <ThreadPrimitive.Viewport className="viewport">
            <div className="column">
              <ThreadPrimitive.Messages>
                {({ message }) => {
                  const item = runs.find((r) => r.id === message.id);
                  return (
                    <MessagePrimitive.Root className={message.role}>
                      {item && (
                        <strong>
                          <Plane />
                          Navi
                        </strong>
                      )}
                      <div className="content">
                        <MessagePrimitive.Parts />
                      </div>
                      {item && (
                        <small className={item.status}>
                          {item.status === "SUCCEEDED" && <CheckCircle2 size={13} />}
                          {labels[item.status]}{" "}
                          {item.finished &&
                            ` · ${((item.finished - item.started) / 1000).toFixed(2)} s`}
                        </small>
                      )}
                    </MessagePrimitive.Root>
                  );
                }}
              </ThreadPrimitive.Messages>
            </div>
          </ThreadPrimitive.Viewport>
        )}
        <div className="column dock">
          {error && <p role="alert">{error}</p>}
          <ComposerPrimitive.Root className="composer">
            <ComposerPrimitive.Input
              placeholder="输入消息，按 Enter 发送…"
              maxLength={1000}
              rows={2}
              autoFocus
            />
            <div className="toolbar">
              <Box size={16} />
              演示 Agent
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
          {empty && (
            <div className="examples">
              {examples.map(({ icon: Icon, label, text }) => (
                <Button key={label} variant="outline" disabled={pending} onClick={() => send(text)}>
                  <Icon size={16} />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
        <footer>本地演示模式 · Fake Harness · 未连接真实模型</footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
