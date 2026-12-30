import { type DashboardHours, dashboard, type Dashboard as Snapshot } from "@navi/protocol/public";
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Cpu,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Server,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { sessionPath } from "../../shared/sessionPath";
import { Plane } from "../../shared/ui/Plane";
import { SandboxPanel } from "./SandboxPanel";
import "./dashboard.css";

const ranges = [
  ["1", "1 小时"],
  ["24", "24 小时"],
  ["168", "7 天"],
] as const;
const statuses = {
  succeeded: "成功",
  failed: "失败",
  interrupted: "中断",
  cancelled: "取消",
} as const;
const keys = ["succeeded", "failed", "interrupted", "cancelled"] as const;
const phase = { active: "已派发", preparing: "准备中", queued: "排队中" };
const reasons = {
  timeout: "执行超时",
  runtime: "实例不可用",
  workspace: "工作区异常",
  model: "模型请求异常",
  other: "未分类",
};
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const day = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const number = (n: number) => n.toLocaleString("zh-CN");
function duration(ms: number) {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
}
function Trend({ data }: { data: Snapshot }) {
  const { buckets, at, hours } = data;
  const sums = buckets.map((b) => keys.reduce((n, k) => n + b[k], 0));
  const total = sums.reduce((a, b) => a + b, 0);
  const ceiling = Math.max(4, Math.ceil(Math.max(...sums) / 4) * 4);
  const width = (Number(hours) * 3600000) / buckets.length;
  const tick = (i: number) => at - width * (buckets.length - i);
  const label = (i: number) =>
    hours === "168" ? day.format(tick(i)) : clock.format(tick(i)).slice(0, 5);
  const [hover, set] = useState<number>();
  const chosen = hover === undefined ? undefined : buckets[hover];
  return (
    <section className="box trend">
      <div className="heading">
        <h2>执行趋势</h2>
        <span>共结束 {number(total)} 次</span>
      </div>
      <div className="legend">
        {keys.map((k) => (
          <span key={k}>
            <i className={k} />
            {statuses[k]} {number(buckets.reduce((n, b) => n + b[k], 0))}
          </span>
        ))}
      </div>
      <div className="plot">
        {[4, 3, 2, 1, 0].map((i) => (
          <div key={i} className="gridline" style={{ bottom: `${25 * i}%` }}>
            <span>{number((ceiling * i) / 4)}</span>
          </div>
        ))}
        <div className="bars">
          {buckets.map((b, i) => (
            <button
              type="button"
              key={tick(i)}
              aria-label={`${label(i)} 至 ${label(i + 1)}，${keys.map((k) => statuses[k] + b[k]).join("，")}`}
              onFocus={() => set(i)}
              onBlur={() => set(undefined)}
              onMouseEnter={() => set(i)}
              onMouseLeave={() => set(undefined)}
              onClick={() => set(i)}
            >
              {keys.map((k) => (
                <i key={k} className={k} style={{ height: `${(100 * b[k]) / ceiling}%` }} />
              ))}
            </button>
          ))}
        </div>
        {total === 0 && <span className="quiet">此时段没有已结束的执行</span>}
        {chosen && hover !== undefined && (
          <div
            className="hint"
            style={{
              left: `${Math.min(100, (100 * (hover + 0.5)) / buckets.length)}%`,
              transform: `translateX(-${(100 * (hover + 0.5)) / buckets.length}%)`,
            }}
          >
            <b>
              {label(hover)} – {label(hover + 1)}
            </b>
            {keys.map((k) => (
              <div key={k}>
                <i className={k} />
                {statuses[k]}
                <strong>{chosen[k]}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="ticks">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i}>{label((i * buckets.length) / 4)}</span>
        ))}
      </div>
    </section>
  );
}

function Nodes({ nodes }: { nodes: Snapshot["nodes"] }) {
  const online = nodes.filter((n) => n.healthy);
  const busy = online.reduce((a, n) => a + (n.active ?? 0), 0);
  const capacity = online.reduce((a, n) => a + (n.capacity ?? 0), 0);
  return (
    <section className="box pool">
      <div className="heading">
        <h2>执行节点</h2>
        <span className={online.length === nodes.length && nodes.length ? "good" : "warn"}>
          {online.length} / {nodes.length} 在线
        </span>
      </div>
      <div className="capacity">
        <span>在线节点并发占用</span>
        <strong>{capacity ? `${busy} / ${capacity}` : "—"}</strong>
      </div>
      <div className="meter">
        <div style={{ width: `${capacity ? Math.min(100, (busy * 100) / capacity) : 0}%` }} />
      </div>
      <div className="nodes">
        {nodes.map((n) => (
          <div className="node" key={n.slot}>
            <Server size={17} />
            <div>
              <b>节点 {String(n.slot).padStart(2, "0")}</b>
              <code title={n.runtimeId ?? undefined}>
                {n.runtimeId?.slice(0, 8) ?? "探测无响应"}
              </code>
            </div>
            <small>{n.healthy ? `${n.active} / ${n.capacity}` : "—"}</small>
            <span className={n.healthy ? "good" : "warn"}>{n.healthy ? "在线" : "不可用"}</span>
          </div>
        ))}
        {!nodes.length && <p>未配置执行节点</p>}
      </div>
    </section>
  );
}

function Records({ data }: { data: Snapshot }) {
  const [live, change] = useState(false);
  const rows = live ? data.live : data.incidents;
  return (
    <section className="box records">
      <div className="heading">
        <div className="tabs">
          <button type="button" aria-pressed={!live} onClick={() => change(false)}>
            最近异常
          </button>
          <button type="button" aria-pressed={live} onClick={() => change(true)}>
            进行中
          </button>
        </div>
        <span>{live ? "按等待和执行总时长排序" : "按结束时间倒序"} · 最多 10 条</span>
      </div>
      {rows.length === 0 ? (
        <div className="empty">
          <CheckCircle2 size={20} />
          {live ? "当前没有排队或执行中的请求" : "此时段没有失败或中断的执行"}
        </div>
      ) : (
        <div className="rows">
          {rows.map((r) => (
            <a key={r.id} href={sessionPath(r.sessionId)}>
              <span className={"phase" in r ? "info" : "warn"}>
                {"phase" in r ? phase[r.phase] : r.status === "FAILED" ? "失败" : "中断"}
              </span>
              <code title={r.id}>{r.id.slice(0, 8)}</code>
              <span>{"reason" in r ? reasons[r.reason] : "执行请求"}</span>
              <span>{duration(("finished" in r ? r.finished : data.at) - r.started)}</span>
              <time>{day.format("finished" in r ? r.finished : r.started)}</time>
              <span className="open-session">
                打开会话 <ArrowUpRight size={14} />
              </span>
            </a>
          ))}
        </div>
      )}
    </section>
  );
}

function Summary({ data }: { data: Snapshot }) {
  const { resources: r, buckets } = data;
  const successes = buckets.reduce((n, b) => n + b.succeeded, 0);
  const errors = buckets.reduce((n, b) => n + b.failed + b.interrupted, 0);
  const count = successes + errors;
  const stats = [
    [
      Activity,
      "当前并发",
      `${r.active + r.preparing}${r.ownerLimit ? ` / ${r.ownerLimit}` : ""}`,
      `执行 ${r.active} · 准备 ${r.preparing} · 排队 ${r.queued}`,
    ],
    [
      CheckCircle2,
      "执行成功率",
      count ? `${((100 * successes) / count).toFixed(1)}%` : "—",
      `成功 ${number(successes)} · 异常 ${number(errors)} · 不含取消`,
    ],
    [Clock3, "P95 耗时", data.p95Ms === null ? "—" : duration(data.p95Ms), "成功执行，含排队时间"],
    [
      Cpu,
      "Token 用量",
      data.metered ? number(data.tokens) : "—",
      data.metered ? `已上报用量的 ${number(data.metered)} 次执行` : "暂无用量上报",
    ],
  ] as const;
  return (
    <>
      {r.globalFull && (
        <div className="notice">
          <TriangleAlert size={16} />
          平台并发已满，新请求将等待可用名额。
        </div>
      )}
      <div className="stats">
        {stats.map(([Icon, name, value, description]) => (
          <section key={name} className="box stat">
            <div>
              <Icon size={17} />
              {name}
            </div>
            <strong>{value}</strong>
            <small>{description}</small>
          </section>
        ))}
      </div>
      <div className="charts">
        <Trend key={data.hours} data={data} />
        <Nodes nodes={data.nodes} />
      </div>
      <Records data={data} />
    </>
  );
}

function Operations() {
  const [query, refresh] = useState<{ hours: DashboardHours }>({ hours: "24" });
  const { hours } = query;
  const [auto, toggle] = useState(true);

  const [data, show] = useState<Snapshot>();
  const [busy, setBusy] = useState(true);
  const [error, fail] = useState("");
  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      setBusy(true);
      try {
        const res = await fetch(`/v1/dashboard?hours=${query.hours}`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (res.status === 401 || res.status === 403) {
          if (!controller.signal.aborted) show(undefined);
          throw Error("auth");
        }
        if (!res.ok) throw Error();
        const next = dashboard.parse(await res.json());
        if (!controller.signal.aborted) {
          show(next);
          fail("");
        }
      } catch (e) {
        if (!controller.signal.aborted)
          fail(
            e instanceof Error && e.message === "auth"
              ? "请核对登录身份与访问权限。"
              : "更新失败，请检查控制面连接。",
          );
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
    };
  }, [query]);
  useEffect(() => {
    if (!auto || busy) return;
    const timer = window.setTimeout(() => refresh({ hours }), 30000);
    return () => window.clearTimeout(timer);
  }, [hours, auto, busy]);
  const snapshot = data?.hours === hours ? data : undefined;
  return (
    <>
      <div className="top">
        <div className="wrap">
          <div className="brand">
            <Plane />
            Navi Plane
            <ChevronRight size={15} />
            <span>运维看板</span>
          </div>
          <div className="controls">
            {snapshot && <time>{clock.format(snapshot.at)} 更新</time>}
            <button type="button" onClick={() => toggle(!auto)} aria-pressed={auto}>
              {auto ? <Pause size={14} /> : <Play size={14} />}
              {auto ? "每 30 秒" : "已暂停"}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label="刷新看板"
              onClick={() => refresh({ hours })}
            >
              <RefreshCw size={15} className={busy ? "spin" : ""} />
            </button>
          </div>
        </div>
      </div>
      <main className="wrap">
        <div className="intro">
          <div>
            <h1>运行概览</h1>
            <p>
              {snapshot?.actor.tenantId === "local"
                ? "本地账号"
                : snapshot
                  ? `${snapshot.actor.tenantId} / ${snapshot.actor.ownerId}`
                  : "当前账号"}
              的执行数据 · 节点状态为平台共享信息
            </p>
          </div>
          <div className="ranges">
            {ranges.map(([key, name]) => (
              <button
                type="button"
                key={key}
                aria-pressed={hours === key}
                onClick={() => refresh({ hours: key })}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        {error && (
          <div className="notice" role="alert">
            <TriangleAlert size={16} />
            {error}
            {snapshot && " 当前展示上次成功更新的数据。"}
          </div>
        )}
        {snapshot ? (
          <>
            <Summary data={snapshot} />
            {snapshot.sandboxes && (
              <SandboxPanel
                inventory={snapshot.sandboxes}
                at={snapshot.at}
                stale={!!error}
                refresh={() => refresh((prev) => ({ ...prev }))}
              />
            )}
          </>
        ) : busy ? (
          <p className="empty" role="status">
            <LoaderCircle className="spin" size={18} />
            正在读取运行数据…
          </p>
        ) : null}
      </main>
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Operations />);
