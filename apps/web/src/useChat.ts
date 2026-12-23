import { type ThreadMessageLike, useExternalStoreRuntime } from "@assistant-ui/react";
import { type Run, run } from "@navi/protocol";
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
export const labels = {
  SUCCEEDED: "执行成功",
  FAILED: "执行失败",
  CANCELLED: "已停止",
  RUNNING: "执行中",
};
function messagesFor(item: Run): ThreadMessageLike[] {
  return [
    { id: `${item.id}-user`, role: "user", content: item.text },
    {
      id: item.id,
      role: "assistant",
      content: [
        ...(item.thinking ? [{ type: "reasoning" as const, text: item.thinking.text }] : []),
        ...(item.answer ? [{ type: "text" as const, text: item.answer }] : []),
      ],
    },
  ];
}

export function useChat(
  id: string,
  choice: string | null,
  available: boolean,
  onSent: (id: string) => void,
) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [pending, setPending] = useState(Boolean(id));
  const [disconnected, setDisconnected] = useState(false);
  const [error, setError] = useState("");
  const latest = runs.at(-1);
  const running = latest?.status === "RUNNING" ? latest.id : undefined;
  useEffect(() => {
    if (!id) return;
    api
      .history(id)
      .then(setRuns)
      .catch(() => setError("会话加载失败"))
      .finally(() => setPending(false));
  }, [id]);
  useEffect(() => {
    if (!running) return;
    const source = new EventSource(`/v1/runs/${running}/events`);
    source.onerror = () => setDisconnected(true);
    source.onopen = () => setDisconnected(false);
    source.onmessage = (event) => {
      const data = run.parse(JSON.parse(event.data));
      if (data.status !== "RUNNING") source.close();
      setRuns((current) =>
        current.map((old) => (old.id === data.id && old.sequence < data.sequence ? data : old)),
      );
    };
    return () => source.close();
  }, [running]);
  async function send(text: string) {
    if (!available || pending || running || !text.trim()) return;
    setPending(true);
    setError("");
    try {
      const target = id || (await api.create(choice)).id;
      const item = await api.send(target, text);
      setRuns((prev) => [...prev, item]);
      onSent(target);
    } catch (e) {
      runtime.thread.composer.setText(text);
      setError(e instanceof Error ? e.message : "发送失败");
    } finally {
      setPending(false);
    }
  }
  async function rate(id: string, value: Run["feedback"]) {
    const result = await api.feedback(id, value);
    setRuns((current) =>
      current.map((item) => (item.id === id && item.sequence < result.sequence ? result : item)),
    );
  }
  const messages = useMemo(() => runs.flatMap(messagesFor), [runs]);
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: (message) => message,
    isRunning: Boolean(running),
    isDisabled: pending || !available,
    onNew: async (message) => {
      const part = message.content[0];
      if (part?.type === "text") await send(part.text);
    },
    onCancel: async () => {
      if (running) await api.cancel(running).catch(() => setError("停止失败"));
    },
  });

  return {
    rate,
    runtime,
    runs,
    latest,
    running,
    pending,
    error: disconnected && running ? "连接中断，正在重新连接…" : error,
    send,
  };
}
