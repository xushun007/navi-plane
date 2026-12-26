import type { SandboxResource } from "@navi/protocol/public";
import {
  Check,
  Cloud,
  Copy,
  Pause,
  Play,
  RefreshCw,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../shared/ui/Button";
import { TerminalDialog } from "../terminal/TerminalDialog";
import { Services } from "./Services";
import { useSandbox } from "./useSandbox";
import "./sandbox.css";

const states = {
  empty: "未创建",
  running: "运行中",
  paused: "已休眠",
  released: "已释放",
  unknown: "状态未知",
};

function duration(seconds: number) {
  const parts: string[] = [];
  for (const [unit, label] of [
    [86400, "天"],
    [3600, "小时"],
    [60, "分钟"],
    [1, "秒"],
  ] as const) {
    const value = Math.floor(seconds / unit);
    seconds %= unit;
    if (value) parts.push(`${value} ${label}`);
  }
  return parts.join(" ") || "0 秒";
}

function SandboxId({ id }: { id: string }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setFeedback("已复制");
    } catch {
      setFeedback("请手动复制");
    }
  }
  return (
    <div className="sandbox-id">
      <code>{id}</code>
      <Button variant="ghost" aria-label="复制沙箱 ID" title="复制沙箱 ID" onClick={copy}>
        {feedback === "已复制" ? <Check size={15} /> : <Copy size={15} />}
        <span role="status">{feedback}</span>
      </Button>
    </div>
  );
}

function Details({ resource }: { resource: SandboxResource }) {
  const { cpu, memoryMB, id, startedAt, lastUsedAt, estimatedCny, activeMs } = resource;
  return (
    <>
      {id && (
        <>
          <h3>沙箱 ID</h3>
          <SandboxId key={id} id={id} />
        </>
      )}
      <dl className="sandbox-stats">
        <div>
          <dt>CPU</dt>
          <dd>{cpu === undefined ? "—" : `${cpu} vCPU`}</dd>
        </div>
        <div>
          <dt>内存</dt>
          <dd>{memoryMB === undefined ? "—" : `${memoryMB / 1024} GiB`}</dd>
        </div>
        <div>
          <dt>累计运行</dt>
          <dd>{duration(activeMs / 1000)}</dd>
        </div>
        <div>
          <dt>预估算力费</dt>
          <dd>{estimatedCny === undefined ? "暂无估算" : `¥${estimatedCny.toFixed(4)}`}</dd>
        </div>
      </dl>
      <p>按中国内地通用型单价估算 CPU 与内存费用，实际费用以云服务账单为准。</p>
      <dl className="sandbox-times">
        {startedAt !== undefined && (
          <div>
            <dt>启动时间</dt>
            <dd>{new Date(startedAt).toLocaleString()}</dd>
          </div>
        )}
        {lastUsedAt !== undefined && (
          <div>
            <dt>最近使用</dt>
            <dd>{new Date(lastUsedAt).toLocaleString()}</dd>
          </div>
        )}
      </dl>
    </>
  );
}

function SandboxPanel({
  sessionId,
  close,
  connect,
}: {
  sessionId: string;
  close: () => void;
  connect: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { resource, error, pending, load } = useSandbox(sessionId);
  const [services, showServices] = useState(false);
  const [confirming, confirm] = useState<string>();
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  const paused = resource?.state === "paused";
  const id = resource?.id;
  const busy = resource?.busy;
  const locked = !!error || !!pending || busy;
  return (
    <dialog className="sandbox-panel" ref={dialog} aria-label="云沙箱资源" onCancel={close}>
      <div className="sandbox-top">
        <Cloud size={21} />
        <h2>云沙箱资源</h2>
        <Button
          variant="ghost"
          disabled={!!pending}
          aria-label="刷新沙箱状态"
          title="刷新沙箱状态"
          onClick={() => load()}
        >
          <RefreshCw size={16} />
        </Button>
        <Button variant="ghost" aria-label="关闭沙箱面板" onClick={close}>
          <X size={18} />
        </Button>
      </div>
      {resource?.state === "running" && !resource.unconfirmed && id && (
        <div className="service-tabs">
          <Button variant="ghost" aria-pressed={!services} onClick={() => showServices(false)}>
            概览
          </Button>
          <Button
            variant="ghost"
            aria-pressed={services}
            onClick={() => {
              confirm(undefined);
              showServices(true);
            }}
          >
            服务
          </Button>
        </div>
      )}
      {error && (
        <div role="alert">
          {error}{" "}
          <Button variant="ghost" disabled={!!pending} onClick={() => load()}>
            刷新状态
          </Button>
        </div>
      )}
      {!resource && !error && <p role="status">正在读取云沙箱…</p>}
      {services && resource?.state === "running" && !resource.unconfirmed && id ? (
        <Services key={id} session={sessionId} id={id} locked={!!busy || !!error} close={close} />
      ) : (
        resource && (
          <>
            <div
              className="sandbox-state"
              data-state={error ? "unknown" : resource.state}
              role="status"
            >
              {error ? "状态待核实" : states[resource.state]}
            </div>
            {resource.unconfirmed && (
              <p role="alert">
                上次操作结果尚未确认，已暂停续聊和终端。已保存的工作文件仍保留。
                {id && resource.state !== "released"
                  ? "请刷新状态，确认可丢弃临时内容后销毁该实例。"
                  : "请联系管理员核实云端实例和共享存储。"}
              </p>
            )}
            {resource.state === "empty" ? (
              <p>本会话首次调用 Bash 时会创建云沙箱。</p>
            ) : (
              <Details resource={resource} />
            )}
            {resource.state === "released" && !resource.unconfirmed && (
              <p>下次执行 Bash 时，将从已保存的工作区文件创建新沙箱。</p>
            )}
            {resource.state === "unknown" && <p>未能确认实例状态，请稍后刷新。</p>}
            {resource.state !== "released" && !resource.unconfirmed && (
              <p>
                空闲 {duration(resource.idleSeconds)} 后休眠，连续{" "}
                {duration(resource.retentionSeconds)} 未使用将释放。
              </p>
            )}
            {paused && !resource.unconfirmed && !error && (
              <p>下次执行 Bash 时会自动唤醒。休眠期间可能产生存储费用。</p>
            )}
            {busy && <p>会话或沙箱正忙，完成后可管理资源。</p>}
            {id &&
              (paused ||
                resource.state === "running" ||
                (resource.state === "unknown" && resource.unconfirmed)) &&
              (confirming === id && !busy && !error ? (
                <section className="sandbox-confirm" aria-label="销毁确认">
                  <strong>确定销毁此沙箱？</strong>
                  <p>将停止所有进程并丢弃临时文件和依赖。已保存的工作区文件仍会保留。</p>
                  <div className="sandbox-actions">
                    <Button variant="ghost" disabled={!!pending} onClick={() => confirm(undefined)}>
                      取消
                    </Button>
                    <Button
                      className="sandbox-danger"
                      disabled={locked}
                      onClick={() => {
                        confirm(undefined);
                        void load({ action: "destroy", id });
                      }}
                    >
                      确认销毁
                    </Button>
                  </div>
                </section>
              ) : (
                <div className="sandbox-actions">
                  <Button
                    variant="ghost"
                    className="sandbox-delete"
                    disabled={locked}
                    onClick={() => confirm(id)}
                  >
                    <Trash2 size={15} />
                    {pending === "destroy" ? "销毁中…" : "销毁"}
                  </Button>
                  {!paused && !resource.unconfirmed && (
                    <Button variant="ghost" disabled={locked} onClick={() => connect(id)}>
                      <SquareTerminal size={15} />
                      打开终端
                    </Button>
                  )}
                  <Button
                    disabled={locked || !!resource.unconfirmed}
                    onClick={() => load({ action: paused ? "resume" : "pause", id })}
                  >
                    {paused ? <Play size={15} /> : <Pause size={15} />}
                    {pending === "pause"
                      ? "休眠中…"
                      : pending === "resume"
                        ? "唤醒中…"
                        : paused
                          ? "唤醒"
                          : "休眠"}
                  </Button>
                </div>
              ))}
          </>
        )
      )}
    </dialog>
  );
}

export function SandboxButton({ sessionId }: { sessionId: string }) {
  const [open, show] = useState(false);
  const [terminal, connect] = useState<string>();
  return (
    <>
      <Button
        variant="ghost"
        className="sandbox-trigger"
        aria-label="云沙箱资源"
        title="云沙箱资源"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => show(true)}
      >
        <Cloud size={18} />
        <bdi>云沙箱</bdi>
      </Button>
      {open &&
        createPortal(
          terminal ? (
            <TerminalDialog
              sessionId={sessionId}
              sandboxId={terminal}
              back={() => connect(undefined)}
            />
          ) : (
            <SandboxPanel sessionId={sessionId} close={() => show(false)} connect={connect} />
          ),
          document.body,
        )}
    </>
  );
}
