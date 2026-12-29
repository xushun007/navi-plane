import type { TaskDetail } from "@navi/protocol/public";
import "./stages.css";

export function TaskStages({ item, status }: { item: TaskDetail; status: string }) {
  const { spec, stage, attempts, count, advice } = item;
  if (!spec.stages) return null;
  const total = spec.stages.length;
  const latest = new Map<number, number>();
  let accepted = 0;
  for (const [index, attempt] of attempts.entries()) {
    if (latest.has(attempt.stage)) continue;
    latest.set(attempt.stage, index);
    if (attempt.decision === "accept") accepted++;
  }
  const remaining = spec.maxRuns === undefined ? Infinity : spec.maxRuns - count - advice.length;
  const current = attempts[0];
  const inFlightOrReady =
    current?.stage === stage &&
    (current.status === "RUNNING" || (current.status === "SUCCEEDED" && !current.decision));
  const needed = total - accepted - (inFlightOrReady ? 1 : 0);
  return (
    <section aria-label="阶段进度" className="task-stages">
      <div>
        <strong>
          阶段 {stage} / {total}
        </strong>
        <small>已验收 {accepted} 项</small>
      </div>
      <progress value={accepted} max={total} aria-label="已验收阶段" />
      <ol>
        {spec.stages.map((line, i) => {
          const n = i + 1;
          const index = latest.get(n);
          const attempt = index === undefined ? undefined : attempts[index];
          const done = attempt?.decision === "accept";
          const active = n === stage && !done;
          const label = done
            ? "已验收"
            : active
              ? status
              : item.status === "CANCELLED"
                ? "已取消"
                : "未开始";
          return (
            <li key={n} aria-current={active ? "step" : undefined} data-approved={done}>
              <span>
                {n}. {line}
              </span>
              <small>
                {label}
                {index !== undefined && ` · 第 ${count - index} 轮`}
              </small>
            </li>
          );
        })}
      </ol>
      {remaining < needed && item.status !== "CANCELLED" && (
        <small role="status">
          按当前计划还需至少 {needed} 次执行，剩余 {remaining} 次，无法完成全部阶段。
        </small>
      )}
    </section>
  );
}
