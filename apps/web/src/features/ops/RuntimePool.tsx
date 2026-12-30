import type { Dashboard } from "@navi/protocol/public";
import { Server } from "lucide-react";
import { useState } from "react";
import "./runtime-pool.css";

type Slot = Dashboard["nodes"][number];
type Props = { data: Dashboard; stale: boolean; refresh: () => void };

function load(node: Slot) {
  return Math.max(node.active ?? 0, node.admission?.reserved ?? 0);
}

export function RuntimePool({ data, stale, refresh }: Props) {
  const [pending, setPending] = useState("");
  const [message, report] = useState("");
  const online = data.nodes.filter((n) => n.healthy);
  const accepting = online.filter((n) => !n.admission?.paused);
  const busy = accepting.reduce((n, node) => n + load(node), 0);
  const capacity = accepting.reduce((n, node) => n + (node.capacity ?? 0), 0);
  async function change(node: Slot) {
    const { runtimeId, admission } = node;
    if (!runtimeId || !admission || pending || stale || !data.canManageRuntimes) return;
    const paused = !admission.paused;
    const warning = paused
      ? `暂停接单后，已派发的执行会继续。${accepting.length === 1 ? "这是最后一个在线接单节点，新请求可能排队超时。" : ""}`
      : "恢复接单后，此节点将重新参与任务分配。";
    if (
      !window.confirm(
        `节点 ${node.slot} · ${runtimeId}\n${warning}\n确认${paused ? "暂停" : "恢复"}接单？`,
      )
    )
      return;
    setPending(runtimeId);
    report("");
    try {
      const res = await fetch(`/v1/runtimes/${runtimeId}/admission`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ paused, revision: admission.revision }),
      });
      if (res.status === 409) report("节点或接单状态已变化，请核对最新状态。");
      else if (res.status === 403 || res.status === 401) report("当前账号无节点管理权限。");
      else if (res.status !== 204) throw Error();
      else report(`节点 ${node.slot} 已${paused ? "暂停" : "恢复"}接单。`);
    } catch {
      report("未收到操作确认，请刷新核对。不会自动重试。");
    } finally {
      setPending("");
      refresh();
    }
  }
  return (
    <section className="box pool">
      <div className="heading">
        <h2>执行节点</h2>
        <span className={online.length === data.nodes.length && online.length ? "good" : "warn"}>
          {online.length} / {data.nodes.length} 在线
        </span>
      </div>
      <div className="capacity">
        <span>接单节点占用 · {accepting.length} 台</span>
        <strong>{capacity ? `${busy} / ${capacity}` : "—"}</strong>
      </div>
      <div className="meter">
        <div style={{ width: `${capacity ? Math.min(100, (busy * 100) / capacity) : 0}%` }} />
      </div>
      {message && (
        <p role="status" className="node-note">
          {message}
        </p>
      )}
      {!accepting.length && online.length > 0 && (
        <p className="node-note">所有在线节点均已暂停接单。</p>
      )}
      <div className="nodes">
        {data.nodes.map((n) => {
          const paused = n.admission?.paused;
          const label = !n.healthy
            ? "不可用"
            : paused
              ? load(n) > 0
                ? "排空中"
                : "已暂停"
              : "接单中";
          return (
            <div className="node" key={n.slot}>
              <Server size={17} />
              <div>
                <b>节点 {String(n.slot).padStart(2, "0")}</b>
                <code title={n.runtimeId ?? undefined}>
                  {n.runtimeId?.slice(0, 8) ?? "探测无响应"}
                </code>
              </div>
              <small title="实例活跃数与控制面已派发数中的较大值">
                {n.healthy ? `${load(n)} / ${n.capacity}` : "—"}
              </small>
              <span className={!n.healthy ? "warn" : paused ? "info" : "good"}>{label}</span>
              {data.canManageRuntimes && n.healthy && n.runtimeId && n.admission && (
                <button
                  type="button"
                  disabled={stale || !!pending}
                  onClick={() => void change(n)}
                  aria-label={`${paused ? "恢复" : "暂停"}节点 ${n.slot} 接单`}
                >
                  {pending === n.runtimeId ? "处理中" : paused ? "恢复" : "暂停"}
                </button>
              )}
            </div>
          );
        })}
        {!data.nodes.length && <p>未配置执行节点</p>}
      </div>
    </section>
  );
}
