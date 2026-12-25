import type { Plan, Run } from "@navi/protocol/public";
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleDashed,
  ListChecks,
  LoaderCircle,
} from "lucide-react";
import { memo, useId, useState } from "react";
import "./task-plan.css";

function itemStatus(item: Plan[number], status: Run["status"], disconnected: boolean) {
  if (item.status === "completed") return "已完成";
  if (item.status === "pending") return "待处理";
  if (status !== "RUNNING") return "未完成";
  return disconnected ? "状态待确认" : "进行中";
}

export const TaskPlan = memo(function TaskPlan({
  items,
  status,
  disconnected,
}: {
  items: Plan;
  status: Run["status"];
  disconnected: boolean;
}) {
  const id = useId();
  const [manual, setManual] = useState<boolean>();
  const [all, setAll] = useState(false);
  const completed = items.filter((item) => item.status === "completed").length;
  const current = items.find((item) => item.status === "in_progress");
  const done = completed === items.length;
  const open = manual ?? !done;
  const focus = current
    ? items.indexOf(current)
    : done
      ? items.length - 1
      : items.findIndex((item) => item.status === "pending");
  const start = Math.max(0, Math.min(focus - 1, items.length - 5));
  const occurrences = new Map<string, number>();
  const visible = items
    .map((item) => {
      const occurrence = (occurrences.get(item.title) ?? 0) + 1;
      occurrences.set(item.title, occurrence);
      return { item, key: `${occurrence}-${item.title}` };
    })
    .filter(
      ({ item }, index) =>
        all || item.status === "in_progress" || (index >= start && index < start + 5),
    );
  const hidden = items.length - visible.length;
  return (
    <section className="task-plan" aria-label="任务计划">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setManual(!open)}
      >
        <ListChecks size={17} aria-hidden />
        <strong>任务计划</strong>
        <span aria-live="polite">
          已完成 {completed}/{items.length}
        </span>
        <ChevronDown size={15} aria-hidden />
      </button>
      {!open && current && (
        <div className="plan-summary">
          {itemStatus(current, status, disconnected)} · {current.title}
        </div>
      )}
      <div hidden={!open} id={id}>
        <ol>
          {visible.map(({ item, key }) => {
            const state = itemStatus(item, status, disconnected);
            const active = item.status === "in_progress" && status === "RUNNING" && !disconnected;
            const Icon =
              item.status === "completed"
                ? CheckCircle2
                : item.status === "pending"
                  ? Circle
                  : active
                    ? LoaderCircle
                    : CircleDashed;
            return (
              <li key={key} data-status={item.status}>
                <Icon size={15} className={active ? "spin" : undefined} aria-hidden />
                <span>{item.title}</span>
                <small>{state}</small>
              </li>
            );
          })}
        </ol>
        {items.length > 5 && (all || hidden > 0) && (
          <button type="button" className="plan-more" onClick={() => setAll(!all)}>
            {all ? "收起列表" : `查看全部 ${items.length} 项`}
          </button>
        )}
      </div>
    </section>
  );
});
