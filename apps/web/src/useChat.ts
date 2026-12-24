import { type ThreadMessageLike, useExternalStoreRuntime } from "@assistant-ui/react";
import { applyRunEvent, fileError, maxFiles, type Run, runEvent, totalLimit } from "@navi/protocol";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { attachments, encode } from "./Files";
import { acknowledge, submissionKey, unconfirmed } from "./submission";
export const labels = {
  SUCCEEDED: "执行成功",
  INTERRUPTED: "执行中断，请确认结果后再重试",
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
  pendingId: string,
  choice: string | null,
  available: boolean,
  onSent: (id: string) => void,
) {
  const [runs, setRuns] = useState<Run[]>([]);
  const sending = useRef(false);
  const [pending, setPending] = useState(() => Boolean(id || unconfirmed(pendingId)));
  const selectSent = useEffectEvent(onSent);
  const [disconnected, setDisconnected] = useState(false);
  const [error, setError] = useState("");
  const latest = runs.at(-1);
  const running = latest?.status === "RUNNING" ? latest.id : undefined;
  useEffect(() => {
    let disposed = false;
    async function restore() {
      const previous = unconfirmed(pendingId);
      const receipt = previous ? await api.receipt(id, previous.key).catch(() => null) : null;
      if (disposed) return;
      if (id) {
        const items = await api.history(id);
        if (disposed) return;
        setRuns(items);
        if (previous && receipt && items.some((item) => item.id === receipt.id))
          acknowledge(pendingId, previous.key);
      } else if (previous && receipt) {
        selectSent(receipt.sessionId);
        acknowledge(pendingId, previous.key);
      }
    }
    restore()
      .catch(() => {
        if (!disposed) setError("会话加载失败");
      })
      .finally(() => {
        if (!disposed) setPending(false);
      });
    return () => {
      disposed = true;
    };
  }, [id, pendingId]);
  const currentRun = useEffectEvent(() => latest);
  useEffect(() => {
    const initial = currentRun();
    if (!running || initial?.id !== running) return;
    let current: Run = initial;
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function connect() {
      const connection = new EventSource(`/v1/runs/${current.id}/events?after=${current.sequence}`);
      source = connection;
      connection.onerror = () => {
        setDisconnected(true);
        // A proxy can return a temporary non-SSE response during a restart.
        if (connection.readyState === EventSource.CLOSED) retry = setTimeout(connect, 2000);
      };
      connection.onopen = () => setDisconnected(false);
      connection.onmessage = (event) => {
        try {
          const update = runEvent.parse(JSON.parse(event.data));
          if (event.lastEventId !== String(update.sequence)) throw new Error("Mismatched event ID");
          const data = applyRunEvent(current, update);
          if (data === current) return;
          current = data;
          if (data.status !== "RUNNING") connection.close();
          setRuns((items) =>
            items.map((old) => (old.id === data.id && old.sequence < data.sequence ? data : old)),
          );
        } catch {
          // EventSource acknowledges frames before our validation. Reopen from the last applied ID.
          connection.close();
          setDisconnected(true);
          retry = setTimeout(connect, 1000);
        }
      };
    }
    connect();
    return () => {
      source.close();
      clearTimeout(retry);
    };
  }, [running]);
  async function send(text: string, files: File[] = []) {
    if (sending.current || !available || pending || running || (!text.trim() && !files.length))
      return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      if (files.length > maxFiles || files.reduce((sum, f) => sum + f.size, 0) > totalLimit)
        throw new Error("每次最多 5 个附件，合计不超过 10 MB");
      for (const file of files) {
        const invalid = fileError(file.name, file.size);
        if (invalid) throw new Error(invalid);
      }
      const payload = await Promise.all(files.map(encode));
      const message = text.trim() || "请分析附件";
      const key = await submissionKey(pendingId, choice, message, payload);
      const item = await api.send(id, choice, message, payload, key);
      acknowledge(pendingId, key);
      setRuns((prev) => (prev.some((r) => r.id === item.id) ? prev : [...prev, item]));
      onSent(item.sessionId);
    } catch (e) {
      runtime.thread.composer.setText(text);
      for (const file of files) await runtime.thread.composer.addAttachment(file);
      setError(
        e instanceof TypeError || e instanceof DOMException
          ? "未收到提交确认，保留原消息重试可避免重复执行。"
          : e instanceof Error
            ? e.message
            : "发送失败",
      );
    } finally {
      sending.current = false;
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
    adapters: { attachments },
    messages,
    convertMessage: (message) => message,
    isRunning: Boolean(running),
    isDisabled: pending || !available,
    onNew: async (message) => {
      const text = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      const files = message.attachments?.flatMap((item) => (item.file ? [item.file] : [])) ?? [];
      await send(text, files);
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
