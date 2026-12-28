import {
  type TerminalClient,
  terminalClient,
  terminalServer,
  workspaceLimits,
} from "@navi/protocol/public";
import { CornerUpLeft, RotateCw, Save, SquareTerminal } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import "./terminal.css";

const labels = {
  connecting: "连接中…",
  connected: "已连接",
  saving: "正在保存…",
  closing: "正在保存并关闭…",
  disconnected: "已断开",
  ended: "已结束",
};
const errors: Record<string, string> = {
  SANDBOX_CHANGED: "沙箱已变更，请返回资源面板核对实例。",
  SESSION_BUSY: "会话正忙，请在任务或其他终端结束后重试。",
  TERMINAL_UNAVAILABLE: "无法连接沙箱，请返回资源面板核对运行状态。",
  TERMINAL_IDLE: "终端因空闲断开，请核对工作区文件。",
  TERMINAL_STOP_UNKNOWN:
    "无法确认终端已退出，最近的修改可能未保存。会话已暂停写入，请在沙箱资源面板核对状态。",
  TERMINAL_PROTOCOL: "终端通信异常，请刷新页面后重新连接。",
  TERMINAL_OVERFLOW: "终端数据过多，连接已断开，请核对工作区文件。",
  LEASE_LOST: "会话控制权已变更，请返回资源面板核对状态。",
  WORKSPACE_CONFLICT:
    "沙箱与已保存的工作区不一致。请先核对文件，下一次 Agent 执行 Bash 时会用工作区覆盖沙箱中的 /work。",
  CHECKPOINT_FAILED: "工作区保存失败。请检查 /work 文件数量、大小与类型。",
};
const disconnected = "连接已断开，最近的修改可能未保存。重新连接不会重放命令。";
type Status = keyof typeof labels;
type Props = { sessionId: string; sandboxId: string; back: () => void };

export function TerminalDialog(props: Props) {
  const [attempt, retry] = useState(0);
  return <Connection key={attempt} {...props} reconnect={() => retry(attempt + 1)} />;
}

function Connection({ sessionId, sandboxId, back, reconnect }: Props & { reconnect: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const send = useRef<(frame: TerminalClient) => void>(() => {});
  const [status, setStatus] = useState<Status>("connecting");
  const [error, fail] = useState("");
  const [direct, setDirect] = useState(false);
  const [saved, showSaved] = useState("");
  const [saveFailed, setSaveFailed] = useState(false);
  const { sync } = useArtifactPanel();
  const finish = useEffectEvent(() => back());
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    const container = screen.current;
    if (!container) return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let view: ReturnType<typeof import("./xterm").mountTerminal> | undefined;
    let pending: "close" | "save" | "preflight" | undefined;
    let active = false;
    let mounted = false;
    let timer: number | undefined;
    function stop(message: string) {
      disposed = true;
      active = false;
      clearTimeout(timer);
      view?.disable();
      if (socket) {
        socket.onmessage = socket.onclose = null;
        socket.close();
      }
      fail(message);
      setStatus(message ? "disconnected" : "ended");
    }
    function transmit(frame: TerminalClient) {
      if (!active || pending === "close" || pending === "preflight") return;
      if (socket?.readyState !== WebSocket.OPEN) return stop(disconnected);
      if (!terminalClient.safeParse(frame).success) {
        fail(
          frame.type === "input" ? "单次输入过长，内容未发送，请分段粘贴。" : "无法同步终端尺寸。",
        );
        return;
      }
      if (mounted && frame.type === "close") {
        pending = "close";
        view?.disable();
        setStatus("closing");
        timer = window.setTimeout(() => stop(disconnected), 60000);
        socket.send(JSON.stringify(frame));
        return;
      }
      if (frame.type === "save" || frame.type === "close") {
        // Give users a chance to fix an oversized /work while they can still use this shell.
        pending = frame.type === "close" ? "preflight" : "save";
        clearTimeout(timer);
        timer = window.setTimeout(() => stop(disconnected), 60000);
        fail("");
        setStatus(pending === "preflight" ? "closing" : "saving");
        if (pending === "preflight") view?.disable();
        socket.send(JSON.stringify({ type: "save" }));
        return;
      }
      socket.send(JSON.stringify(frame));
    }
    send.current = transmit;
    async function connect(element: HTMLElement) {
      const { mountTerminal } = await import("./xterm");
      if (disposed) return;
      view = mountTerminal(
        element,
        (data) => transmit({ type: "input", data }),
        (size) => transmit({ type: "resize", cols: size.cols, rows: size.rows }),
      );
      socket = new WebSocket(
        `/v1/sessions/${sessionId}/terminal?expected=${encodeURIComponent(sandboxId)}`,
      );
      socket.onclose = () => stop(disconnected);
      socket.onmessage = ({ data }) => {
        try {
          const event = terminalServer.parse(JSON.parse(data));
          switch (event.type) {
            case "ready":
              mounted = !!event.direct;
              setDirect(mounted);
              active = true;
              clearTimeout(timer);
              setStatus("connected");
              view?.enable();
              break;
            case "output":
              view?.write(event.data);
              break;
            case "saved":
              setSaveFailed(false);
              showSaved(new Date().toLocaleTimeString());
              sync(`terminal-${Date.now()}`);
              if (pending === "preflight") {
                pending = "close";
                socket?.send(JSON.stringify({ type: "close" }));
              } else if (pending === "save") {
                pending = undefined;
                clearTimeout(timer);
                setStatus("connected");
              }
              break;
            case "error":
              if (
                event.code === "CHECKPOINT_FAILED" &&
                (pending === "save" || pending === "preflight")
              ) {
                pending = undefined;
                clearTimeout(timer);
                setSaveFailed(true);
                fail(
                  mounted ? "离线副本保存失败，持久卷中的文件不受影响。" : errors.CHECKPOINT_FAILED,
                );
                view?.enable();
                setStatus("connected");
              } else stop(Object.hasOwn(errors, event.code) ? errors[event.code] : disconnected);
              break;
            case "closed":
              stop("");
              sync(`terminal-${Date.now()}`);
              if (pending === "close") finish();
          }
        } catch {
          stop(errors.TERMINAL_PROTOCOL);
        }
      };
    }
    timer = window.setTimeout(() => stop(errors.TERMINAL_UNAVAILABLE), 60000);
    void connect(container).catch(() => {
      if (!disposed) stop(errors.TERMINAL_UNAVAILABLE);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (socket) {
        socket.onmessage = socket.onclose = null;
        if (active && pending !== "close" && socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ type: "close" }));
        socket.close();
      }
      view?.dispose();
    };
  }, [sessionId, sandboxId, sync]);

  const done = status === "disconnected" || status === "ended";
  const ready = status === "connected";
  return (
    <dialog
      className="terminal-dialog"
      aria-label="沙箱终端"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (done || status === "connecting") back();
      }}
    >
      <div className="terminal-top">
        <SquareTerminal size={20} />
        <h2>沙箱终端</h2>
        <span role="status" data-state={status}>
          {direct && status === "closing" ? "正在关闭…" : labels[status]}
        </span>
        <code title={sandboxId}>{sandboxId}</code>
      </div>
      <div className="terminal-screen" ref={screen} />
      {error && <div role="alert">{error}</div>}
      <div className="terminal-bar">
        <div>
          {saved && <span>上次保存 {saved} · </span>}
          {direct ? (
            "文件直接保存在 /work。离线副本不含 Git 历史和依赖缓存，不会自动回写。"
          ) : (
            <>
              /work 最多 {workspaceLimits.maxEntries} 项、{workspaceLimits.maxBytes / 2 ** 20}{" "}
              MiB，单文件最多 {workspaceLimits.maxFileBytes / 2 ** 20} MiB。临时依赖请放 /tmp。
            </>
          )}
        </div>
        {!direct && saveFailed && ready && (
          <Button
            variant="ghost"
            onClick={() => {
              if (window.confirm("工作区未保存。断开后可能丢失修改，确定断开？")) back();
            }}
          >
            仍然断开
          </Button>
        )}
        {done && (
          <Button variant="ghost" onClick={reconnect}>
            <RotateCw size={15} />
            重新连接
          </Button>
        )}
        {done || status === "connecting" ? (
          <Button onClick={back}>
            <CornerUpLeft size={15} />
            返回资源面板
          </Button>
        ) : (
          <>
            <Button
              variant="ghost"
              disabled={!ready}
              onClick={() => send.current({ type: "save" })}
            >
              <Save size={15} />
              {direct ? "保存离线副本" : "保存工作区"}
            </Button>
            <Button disabled={!ready} onClick={() => send.current({ type: "close" })}>
              {direct ? "关闭终端" : "保存并关闭"}
            </Button>
          </>
        )}
      </div>
    </dialog>
  );
}
