import { type ThreadComposerRuntime, useAui, useAuiState } from "@assistant-ui/react";
import type { Run, SteeringItem } from "@navi/protocol/public";
import { CornerDownLeft, LoaderCircle, MessageSquarePlus } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { api } from "../../shared/api/api";
import { acknowledge, submissionKey } from "./submission";
import "./steering.css";

const labels = {
  queued: "平台已排队",
  accepted: "执行实例已接收，等待模型确认",
  applied: "已纳入模型上下文",
};

type Attempt = {
  runId: string;
  id: string;
  text: string;
  result: SteeringItem | "unknown" | "closed";
};

export function useSteering(
  composer: ThreadComposerRuntime,
  run: Run | undefined,
  supported: boolean,
  connected: boolean,
) {
  const [attempt, setAttempt] = useState<Attempt>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const active = supported && run?.status === "RUNNING";
  const enabled = active && connected && !busy;
  const current = attempt?.runId === run?.id ? attempt : undefined;
  const recorded =
    current && run?.steering.some((item) => item.id === current.id && item.text === current.text);

  // A replayed receipt can arrive before a timed-out HTTP response. Preserve any newer edit.
  useEffect(() => {
    if (!current || !recorded) return;
    acknowledge(`steer.${current.runId}`, current.id);
    if (current.result === "unknown" && composer.getState().text.trim() === current.text)
      composer.setText("");
    setAttempt(undefined);
  }, [current, recorded, composer]);

  async function send() {
    const draft = composer.getState();
    const text = draft.text.trim();
    if (!run || !enabled || lock.current || !text || text.length > 1000 || draft.attachments.length)
      return;
    lock.current = true;
    setBusy(true);
    const slot = `steer.${run.id}`;
    let id = "";
    try {
      id = await submissionKey(slot, null, text, []);
      const result = await api.steer(run.id, { id, text });
      if (result) {
        acknowledge(slot, id);
        if (composer.getState().text === draft.text) composer.setText("");
      }
      setAttempt({ runId: run.id, id, text, result: result ?? "closed" });
    } catch {
      setAttempt({ runId: run.id, id, text, result: "unknown" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !active ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      matchMedia("(pointer:coarse)").matches
    )
      return;
    event.preventDefault();
    if (!event.repeat) void send();
  }
  const result = current?.result;
  const notice =
    !recorded && result ? (
      typeof result === "object" ? (
        <p className="steer-note" role="status">
          {active || result.status === "applied" ? labels[result.status] : "本轮已结束，未确认采用"}
        </p>
      ) : (
        <p role="alert">
          {result === "closed" || !active
            ? "本轮未确认追加，已保留输入。请核对记录后再发送。"
            : "未收到追加确认。核对执行记录后，用原文重试可避免重复提交。"}
        </p>
      )
    ) : null;
  return { active, enabled, busy, send, keyDown, notice };
}

export function SteerButton({
  disabled,
  busy,
  onSend,
}: {
  disabled: boolean;
  busy: boolean;
  onSend: () => void;
}) {
  const ready = useAuiState((s) => !!s.composer.text.trim() && !s.composer.attachments.length);
  return (
    <button
      className="steer-button"
      type="button"
      disabled={disabled || !ready}
      onClick={onSend}
      aria-label="追加指令"
      title="追加指令，不停止当前任务"
    >
      {busy ? <LoaderCircle size={15} className="spin" /> : <CornerDownLeft size={15} />}
      {busy ? "提交中" : "追加"}
    </button>
  );
}

export function SteeringHistory({ run }: { run: Run }) {
  const aui = useAui();
  const editable = useAuiState(
    (s) =>
      !s.thread.isRunning &&
      !s.thread.isDisabled &&
      !s.thread.composer.text &&
      !s.thread.composer.attachments.length,
  );
  return (
    <section className="steering-history" aria-label="追加指令记录" aria-live="polite">
      {run.steering.map((item) => {
        const unconfirmed = run.status !== "RUNNING" && item.status !== "applied";
        return (
          <div key={item.id}>
            <div className="steering-label">
              <MessageSquarePlus size={14} aria-hidden />
              追加指令
              <span>{unconfirmed ? "本轮已结束，未确认采用" : labels[item.status]}</span>
              {unconfirmed && (
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => aui.thread.composer().setText(item.text)}
                >
                  填入输入框
                </button>
              )}
            </div>
            <div className="steering-text">{item.text}</div>
          </div>
        );
      })}
    </section>
  );
}
