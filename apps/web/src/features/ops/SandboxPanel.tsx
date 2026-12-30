import { type SandboxInventory, sandboxResource } from "@navi/protocol/public";
import { useRef, useState } from "react";
import { sessionPath } from "../../shared/sessionPath";
import "./sandbox-panel.css";

type Guest = SandboxInventory["items"][number];
const time = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const operations = {
  pause: "休眠",
  resume: "唤醒",
  destroy: "释放",
  service: "服务操作",
  terminal: "终端",
};
const states = { running: "运行中", paused: "已休眠", released: "已释放" };

function condition(row: Guest) {
  if (row.busy) return row.pending ? `${operations[row.pending]}处理中` : "会话占用中";
  if (row.pending) return `${operations[row.pending]}未确认`;
  if (row.writer) return "写入者未释放";
  if (!row.scoped) return "归属待核对";
  return "空闲";
}

function scheduled(row: Guest, at: number) {
  if (row.dueAt === null) return "无回收计划";
  if (row.busy) return "空闲后检查";
  const release =
    row.lastUsedAt !== null &&
    row.retentionSeconds !== null &&
    Math.max(at, row.dueAt) >= row.lastUsedAt + row.retentionSeconds * 1000;
  const action = row.pending || !row.scoped ? "核对" : release ? "释放" : "休眠";
  const check = action === "核对" ? "状态" : `${action}条件`;
  return row.dueAt <= at ? `已到期 · 待${action}` : `${time.format(row.dueAt)} 检查${check}`;
}

type Props = { inventory: SandboxInventory; at: number; stale: boolean; refresh: () => void };
export function SandboxPanel({ inventory, at, stale, refresh }: Props) {
  const [confirmation, confirm] = useState("");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);

  async function manage(row: Guest, release: boolean) {
    if (!row.id || row.busy || stale || inFlight.current) return;
    inFlight.current = true;
    const id = row.id;
    setPending(row.sessionId);
    confirm("");
    setMessage("");
    try {
      const response = await fetch(`/v1/sessions/${row.sessionId}/sandbox`, {
        cache: "no-store",
        signal: AbortSignal.timeout(60000),
        ...(release && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "destroy", id }),
        }),
      });
      if (response.status === 409 || response.status === 404) {
        setMessage(`${id} 当前忙碌或绑定已变化，请核对最新状态。`);
        return;
      }
      if (!response.ok) throw Error();
      const result = sandboxResource.parse(await response.json());
      if (
        result.id !== id ||
        result.state === "unknown" ||
        result.unconfirmed ||
        result.busy ||
        (release && result.state !== "released")
      )
        throw Error();
      setMessage(result.state === "released" ? `${id} 已释放。` : `${id} 状态已核对。`);
    } catch {
      setMessage(
        `${id} ${release ? "释放结果未确认，未自动重试。请先核对状态。" : "状态未确认，请检查实例归属和节点连接。"}`,
      );
    } finally {
      inFlight.current = false;
      setPending("");
      refresh();
    }
  }
  const { running, paused, uncertain, total, items } = inventory;
  return (
    <section className="box ops-guests" aria-label="我的云沙箱">
      <div className="heading">
        <h2>我的云沙箱</h2>
        <span>
          运行 {running} · 休眠 {paused} · 待核对 {uncertain}
        </span>
      </div>
      <p className="guest-note">
        按会话最近记录展示，自动回收前会重新检查占用。
        {total > items.length && `优先展示待核对及最早到期的 ${items.length} 条，共 ${total} 条。`}
      </p>
      {message && <p role="status">{message}</p>}
      {items.map((row) => {
        const key = JSON.stringify([
          row.sessionId,
          row.id,
          row.observedAt,
          row.state,
          row.scoped,
          row.pending,
          row.busy,
          row.writer,
        ]);
        const disabled = !!pending || stale || row.busy || !row.id;
        const releasable = row.scoped && row.state !== "released" && row.pending !== "destroy";
        return (
          <div className="guest" key={row.sessionId}>
            <div>
              <a href={sessionPath(row.sessionId)}>会话 {row.sessionId.slice(0, 8)}</a>
              <code>{row.id ?? "实例未登记"}</code>
            </div>
            <div>
              <b>{row.state ? states[row.state] : "状态未知"}</b>
              <small className={row.uncertain ? "attention" : ""}>{condition(row)}</small>
            </div>
            <div>
              <span>{scheduled(row, at)}</span>
              <small>
                {row.lastUsedAt !== null
                  ? `上次使用 ${time.format(row.lastUsedAt)}`
                  : "使用时间未知"}
              </small>
            </div>
            <div className="guest-actions">
              {pending === row.sessionId ? (
                <span role="status">处理中…</span>
              ) : (
                <>
                  <button type="button" disabled={disabled} onClick={() => void manage(row, false)}>
                    核对状态
                  </button>
                  {releasable && (
                    <button
                      className="danger"
                      type="button"
                      disabled={disabled}
                      onClick={() => confirm(key)}
                    >
                      释放
                    </button>
                  )}
                </>
              )}
            </div>
            {releasable && !disabled && confirmation === key && (
              <div className="guest-confirm">
                <span>
                  释放 <code>{row.id}</code>{" "}
                  将停止所有进程，丢弃临时文件和依赖。已保存的工作区文件仍会保留。
                </span>
                <button type="button" onClick={() => confirm("")}>
                  取消
                </button>
                <button className="danger" type="button" onClick={() => void manage(row, true)}>
                  确认释放
                </button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
