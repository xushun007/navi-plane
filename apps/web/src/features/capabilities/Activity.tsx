import { useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { toolLabels } from "../runs/runActivity";

type Entries = Awaited<ReturnType<typeof api.activity>>;
const status = { success: "成功", failed: "失败", running: "执行中", interrupted: "未完成" };
function label(entry: Entries[number]) {
  if (entry.status !== "failed") return status[entry.status];
  if (entry.exitCode !== null) return `失败 · 退出码 ${entry.exitCode}`;
  if (entry.tool === "mcp") return "失败 · MCP 工具报错";
  if (entry.tool === "skill") return "失败 · 技能加载失败";
  return "失败 · 无详细错误码";
}

export function Activity() {
  const [pending, setPending] = useState(true);
  const [entries, set] = useState<Entries>();
  useEffect(() => {
    if (!pending) return;
    let active = true;
    api
      .activity()
      .then((data) => {
        if (active) set(data);
      })
      .catch(() => {
        if (active) set(undefined);
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [pending]);
  const completed = entries?.filter((e) => e.status === "success" || e.status === "failed") ?? [];
  const success = completed.filter((e) => e.status === "success").length;
  const durations = completed.flatMap((e) => (e.durationMs === null ? [] : [e.durationMs]));
  return (
    <>
      <div className="cap-line">
        <p>我的全部会话 · 最近 100 个工具步骤</p>
        <Button variant="outline" disabled={pending} onClick={() => setPending(true)}>
          刷新记录
        </Button>
      </div>
      {pending ? (
        <p role="status">正在读取记录…</p>
      ) : !entries ? (
        <p role="alert">无法读取记录，请重试</p>
      ) : !entries.length ? (
        <p>还没有工具调用记录</p>
      ) : (
        <>
          <div className="cap-metrics">
            <div>
              调用次数<strong>{entries.length}</strong>
            </div>
            <div>
              成功率
              <strong>
                {completed.length ? `${Math.round((success / completed.length) * 100)}%` : "—"}
              </strong>
            </div>
            <div>
              平均耗时
              <strong>
                {durations.length
                  ? `${Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)} ms`
                  : "—"}
              </strong>
            </div>
          </div>
          <p>成功率按已返回结果计算。平均耗时包含参数准备，仅统计有完整计时的结果。</p>
          {entries.map((e) => (
            <article key={e.id}>
              <div className="cap-line">
                <strong>
                  {toolLabels[e.tool]} {e.name}
                </strong>
                <span data-status={e.status}>{label(e)}</span>
              </div>
              <small>
                {new Date(e.time).toLocaleString()} ·{" "}
                {e.durationMs === null ? "无完整计时" : `${e.durationMs} ms`}
              </small>
            </article>
          ))}
        </>
      )}
    </>
  );
}
