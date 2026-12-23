import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
} from "@assistant-ui/react";
import type { Target } from "@navi/protocol";
import { ArrowUp, Box, Calculator, CaseSensitive, CheckCircle2, Hand, Square } from "lucide-react";
import { useState } from "react";
import { Button } from "./Button";
import { Hero, Plane } from "./Plane";
import { labels, useChat } from "./useChat";

const examples = [
  { icon: Calculator, label: "计算 24 × 7", text: "计算 24 × 7" },
  { icon: CaseSensitive, label: "反转字符串", text: "反转 Navi Plane" },
  { icon: Hand, label: "打个招呼", text: "你好，Navi！" },
];
interface Props {
  target?: Target;
  configured: Target;
  id: string;
  details: boolean;
  onSent: (id: string) => void;
}
export function Chat({ id, details, onSent, target, configured }: Props) {
  const [useSdk, choose] = useState(false);
  const selected = id ? target : useSdk ? configured : null;
  const sdk = id ? Boolean(target) : useSdk;
  const name = sdk ? (selected?.model ?? "Claude Agent SDK") : "演示 Agent";
  const available =
    (!id || target !== undefined) &&
    (!sdk || Boolean(selected && selected.ref === configured?.ref));
  const info = !sdk
    ? "本地演示模式 · Fake Harness · 未连接真实模型"
    : available
      ? `${name} · Claude Agent SDK · 将使用 API 额度`
      : configured
        ? "模型配置已变更，请新建会话"
        : "请在根目录 .env 配置 MODEL_BASE_URL、MODEL_API_KEY 和 MODEL_NAME";
  const { runtime, runs, latest, running, pending, error, send } = useChat(
    id,
    selected?.ref ?? null,
    available,
    onSent,
  );
  const empty = !latest;
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={empty ? "thread empty" : "thread"}>
        {details && (
          <section className="details">
            <strong>执行详情</strong>
            {latest ? (
              <>
                <p>
                  {labels[latest.status]} · {sdk ? `${name} · Claude Agent SDK` : "Fake Harness"}
                </p>
                Session ID<code>{id}</code>Run ID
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
          {empty && (
            <div className="examples">
              {examples.map(({ icon: Icon, label, text }) => (
                <Button
                  key={label}
                  variant="outline"
                  disabled={pending || !available}
                  onClick={() => send(text)}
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
