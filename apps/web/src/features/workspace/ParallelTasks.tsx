import { type ParallelPair, parallelPair } from "@navi/protocol/public";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { sessionPath } from "../../shared/sessionPath";
import { Button } from "../../shared/ui/Button";

const labels = {
  RUNNING: "排队或执行中",
  SUCCEEDED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
  INTERRUPTED: "已中断",
};

export function ParallelTasks({ source, archived }: { source: string; archived: boolean }) {
  const url = `/v1/workspaces/${source}/parallel`;
  const [open, expand] = useState(false);
  const [pairs, setPairs] = useState<ParallelPair[]>([]);
  const [selected, select] = useState("");
  const [error, fail] = useState("");
  const [readError, warn] = useState("");
  const [pending, busy] = useState(false);
  const [revision, reload] = useState(0);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const slot = `navi:parallel:${source}`;
  // Keep only the receipt key across reloads. Never cache prompts or answers.
  const [uncertain, setUncertain] = useState(() => {
    try {
      return sessionStorage.getItem(slot) ?? "";
    } catch {
      return "";
    }
  });
  const clearReceipt = useCallback(
    (key: string) => {
      try {
        if (sessionStorage.getItem(slot) === key) sessionStorage.removeItem(slot);
      } catch {
        // A stale key only triggers a read on the next mount.
      }
      setUncertain("");
    },
    [slot],
  );
  const current = pairs.find((pair) => pair.key === selected) ?? pairs[0];

  useEffect(() => {
    if (!open || pending) return;
    if (revision > 0) warn("");
    let active = true;
    let timer: number | undefined;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) throw new Error();
        const rows = parallelPair.array().parse(await response.json());
        // A pending or selected pair can fall outside the latest 20.
        const lookup = uncertain || selected;
        if (lookup && !rows.some((row) => row.key === lookup)) {
          const receipt = await fetch(url, {
            headers: { "Idempotency-Key": lookup },
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          });
          if (!receipt.ok) throw new Error();
          const found = parallelPair
            .array()
            .parse(await receipt.json())
            .find((row) => row.key === lookup);
          if (found) rows.unshift(found);
        }
        if (!active) return;
        setPairs(rows);
        warn("");
        if (uncertain && rows.some((row) => row.key === uncertain)) {
          select(uncertain);
          clearReceipt(uncertain);
          fail("");
          setA("");
          setB("");
        }
        if (rows.some((row) => row.a.status === "RUNNING" || row.b.status === "RUNNING"))
          timer = window.setTimeout(load, 4000);
      } catch {
        if (active) warn("无法刷新任务，已有结果可能过期。");
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, open, pending, revision, uncertain, selected, clearReceipt]);

  async function start() {
    if (pending || archived || !a.trim() || !b.trim()) return;
    const key = uncertain || crypto.randomUUID();
    try {
      const saved = sessionStorage.getItem(slot);
      if (saved && saved !== key) {
        setUncertain(saved);
        return;
      }
      sessionStorage.setItem(slot, key);
    } catch {
      fail("无法保存请求编号，未提交。请允许当前标签页使用会话存储。");
      return;
    }
    busy(true);
    fail("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ a, b }),
        signal: AbortSignal.timeout(30000),
      });
      if ([400, 404, 409].includes(response.status)) {
        if (uncertain) {
          fail("原请求未确认，请核对原指令并刷新任务。");
          return;
        }
        clearReceipt(key);
        fail("任务未提交，请核对工作区状态和输入。");
        return;
      }
      if (!response.ok) throw new Error();
      const pair = parallelPair.parse(await response.json());
      if (pair.key !== key) throw new Error();
      setPairs((prev) => [pair, ...prev.filter((row) => row.key !== key)]);
      select(key);
      clearReceipt(key);
      setA("");
      setB("");
    } catch {
      setUncertain(key);
      fail("提交结果未知，请刷新核对。再次确认将沿用原请求编号。");
    } finally {
      busy(false);
    }
  }
  async function cancel(id: string) {
    busy(true);
    fail("");
    try {
      await api.cancel(id);
    } catch {
      fail("取消结果未知，请刷新核对。");
    } finally {
      busy(false);
    }
  }
  return (
    <details onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>并行任务与结果对比</summary>
      <div className="parallel-tasks">
        {!archived && (
          <>
            <span>
              从上方基准提交创建两个独立会话，不复制当前修改或对话。两项分别排队，运行可能产生模型与沙箱费用。
            </span>
            {uncertain && (
              <span role="status">
                请求 {uncertain.slice(0, 8)}{" "}
                仍待确认。请先刷新任务，未找到时可填写原指令并沿用原编号提交。
              </span>
            )}
            <label>
              任务 A
              <textarea
                rows={2}
                maxLength={1000}
                disabled={pending}
                value={a}
                onChange={(e) => setA(e.target.value)}
              />
            </label>
            <label>
              任务 B
              <textarea
                rows={2}
                maxLength={1000}
                disabled={pending}
                value={b}
                onChange={(e) => setB(e.target.value)}
              />
            </label>
            <Button disabled={pending || !a.trim() || !b.trim()} onClick={() => void start()}>
              {uncertain ? "确认原请求" : "提交两个任务"}
            </Button>
          </>
        )}
        {error && <span role="alert">{error}</span>}
        <Button variant="outline" disabled={pending} onClick={() => reload((n) => n + 1)}>
          刷新任务
        </Button>
        {readError && <span role="alert">{readError}</span>}
        {current && (
          <>
            <label>
              最近任务
              <select value={current.key} onChange={(e) => select(e.target.value)}>
                {pairs.map((pair) => (
                  <option key={pair.key} value={pair.key}>
                    {pair.key.slice(0, 8)} · {pair.a.text.slice(0, 24)} / {pair.b.text.slice(0, 24)}
                  </option>
                ))}
              </select>
            </label>
            <div className="parallel-compare">
              {(["a", "b"] as const).map((side) => {
                const task = current[side];
                const name = side.toUpperCase();
                return (
                  <section key={task.id}>
                    <strong>
                      任务 {name} · {labels[task.status]}
                    </strong>
                    <div>{task.text}</div>
                    <code>{task.branch}</code>
                    <p>
                      {task.answer || "暂无输出"}
                      {task.truncated && "…（查看完整会话）"}
                    </p>
                    <a href={sessionPath(task.sessionId)}>打开会话 {name}</a>
                    {task.status === "RUNNING" && (
                      <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => void cancel(task.id)}
                      >
                        取消任务 {name}
                      </Button>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
