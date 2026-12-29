import { type AgentTarget, externalHarness, type TaskDetail } from "@navi/protocol/public";
import { useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

function label(target: AgentTarget) {
  return `${target.agent.name} · ${target.model} · ${target.ref.slice(0, 8)}`;
}

export function TaskAssignee({
  item,
  busy,
  assign,
  pending,
}: {
  item?: TaskDetail;
  busy: boolean;
  pending?: (dirty: boolean) => void;
  assign?: (ref: string | null) => void;
}) {
  const [agents, setAgents] = useState<AgentTarget[]>();
  const [failed, fail] = useState(false);

  const current = item?.executor;
  const [ref, select] = useState(current?.ref ?? "");
  useEffect(() => {
    if (failed) return;
    let active = true;
    api
      .capabilities()
      .then((data) => {
        if (active) setAgents(data.agents ?? []);
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [failed]);
  if (failed)
    return (
      <small role="alert">
        无法读取智能体。
        <Button type="button" variant="ghost" onClick={() => fail(false)}>
          重新加载
        </Button>
      </small>
    );
  if (!agents) return <small>正在读取智能体…</small>;
  if (!agents.length && !current) return null;
  const selected = agents.find((a) => a.ref === ref);
  return (
    <>
      <label>
        执行智能体
        <select
          name="assigneeRef"
          value={ref}
          onChange={(e) => {
            select(e.target.value);
            pending?.(e.target.value !== (current?.ref ?? ""));
          }}
          disabled={busy}
        >
          {!item?.dueAt && <option value="">暂不指派</option>}
          {current && !agents.some((a) => a.ref === current.ref) && (
            <option value={current.ref}>{current.agent?.name ?? current.model} · 当前不可用</option>
          )}
          {agents.map((a) => (
            <option key={a.ref} value={a.ref}>
              {label(a)}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <small>
          {selected.agent.description}{" "}
          {selected.harness === externalHarness &&
            "外部服务将收到本轮任务指令和绑定的文件，不会收到会话历史。"}
          {selected.cloud ? "云沙箱" : selected.sandbox ? "本地沙箱" : ""}
        </small>
      )}
      {assign && ref !== (current?.ref ?? "") && (
        <Button type="button" variant="outline" disabled={busy} onClick={() => assign(ref || null)}>
          {ref ? (current ? "确认改派" : "确认指派") : "取消指派"}
        </Button>
      )}
    </>
  );
}
