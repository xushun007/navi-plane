import { type ThreadMessageLike, useExternalStoreRuntime } from "@assistant-ui/react";
import { applyRunEvent, runEvent } from "@navi/protocol/events";
import { fileError, maxFiles, type Run, totalLimit } from "@navi/protocol/public";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { api, StaleContinuation, StaleVersion } from "../../shared/api/api";
import type { ArtifactDraft } from "../artifacts/ArtifactDraft";
import { attachments, encode } from "../attachments/Files";
import { acknowledge, submissionKey, unconfirmed } from "./submission";
export const labels = {
  SUCCEEDED: "执行成功",
  INTERRUPTED: "执行中断",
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
        ...(item.thinking?.text ? [{ type: "reasoning" as const, text: item.thinking.text }] : []),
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
  draft: ArtifactDraft,
  projectId?: string,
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
  async function send(
    text: string,
    files: (File | { id: string; name: string })[] = [],
    continueFrom?: string,
  ) {
    if (sending.current || !available || pending || running || (!text.trim() && !files.length))
      return;
    const artifact = draft.reference?.artifact;
    sending.current = true;
    setPending(true);
    setError("");
    let key: string | undefined;
    try {
      const selected = files.map((file) => {
        if (file instanceof File) return file;
        const info = runs
          .flatMap((run) => run.files)
          .find((item) => item.kind === "input" && item.id === file.id);
        if (!info) throw new Error("历史附件不可用，请重新选择");
        return { name: info.name, size: info.bytes, fileId: info.id };
      });
      if (new Set(selected.map((item) => item.name)).size !== selected.length)
        throw new Error("附件名称重复，请移除同名文件");
      if (files.length > maxFiles || selected.reduce((sum, f) => sum + f.size, 0) > totalLimit)
        throw new Error("每次最多 5 个附件，合计不超过 10 MB");
      for (const file of selected) {
        const invalid = fileError(file.name, file.size);
        if (invalid) throw new Error(invalid);
      }
      const payload = await Promise.all(
        selected.map((item) => (item instanceof File ? encode(item) : { fileId: item.fileId })),
      );
      const message = text.trim() || "请分析附件";
      key = await submissionKey(
        pendingId,
        choice,
        message,
        payload,
        continueFrom,
        artifact,
        projectId,
      );
      const item = await api.send(
        id,
        choice,
        message,
        payload,
        key,
        continueFrom,
        artifact,
        projectId,
      );
      acknowledge(pendingId, key);
      if (artifact) draft.clear();
      setRuns((prev) => (prev.some((r) => r.id === item.id) ? prev : [...prev, item]));
      onSent(item.sessionId);
    } catch (e) {
      if (e instanceof StaleContinuation && key) {
        acknowledge(pendingId, key);
        const history = await api.history(id).catch(() => null);
        if (history) setRuns(history);
        setError(
          history
            ? "会话已更新，未发送“继续”。请先查看最新回复。"
            : "会话已更新，未发送“继续”。无法加载最新消息，请刷新页面。",
        );
        return;
      }
      if (!continueFrom) {
        runtime.thread.composer.setText(text);
        for (const file of files)
          await runtime.thread.composer.addAttachment(
            file instanceof File ? file : { ...file, content: [] },
          );
      }
      if (e instanceof StaleVersion && key) {
        acknowledge(pendingId, key);
        draft.reject();
        return;
      }
      setError(
        e instanceof TypeError || e instanceof DOMException
          ? continueFrom
            ? "未收到提交确认，重新点击“继续”可使用原请求重试。"
            : "未收到提交确认，保留原消息重试可避免重复执行。"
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
      const files =
        message.attachments?.map((item) => item.file ?? { id: item.id, name: item.name }) ?? [];
      await send(text, files);
    },
    onCancel: async () => {
      if (running) await api.cancel(running).catch(() => setError("停止失败"));
    },
  });

  function recover() {
    if (!latest || draft.reference || sending.current || !available || pending || running) return;
    const composer = runtime.thread.composer;
    const input = composer.getState();
    if (input.text || input.attachments.length) return;
    if (latest.status === "INTERRUPTED") {
      void send("继续", [], latest.id);
    } else if (latest.status === "FAILED" || latest.status === "CANCELLED") {
      setError("");
      composer.setText(latest.text);
    }
  }

  return {
    recover,
    rate,
    runtime,
    runs,
    latest,
    running,
    pending,
    disconnected,
    error: disconnected && running ? "连接中断，正在重新连接…" : error,
    send,
  };
}
