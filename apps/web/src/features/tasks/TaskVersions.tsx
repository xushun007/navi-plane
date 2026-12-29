import type { FileInfo, TaskDetail } from "@navi/protocol/public";
import type { diffLines } from "diff";
import { useEffect, useMemo, useState } from "react";

import { readSource } from "../artifacts/readSource";

import { TaskArchive } from "./TaskArchive";

type Version = FileInfo & { label: string; url: string };
const limit = 128 * 1024;

function Comparison({ before, after }: { before: Version; after: Version }) {
  const [changes, set] = useState<ReturnType<typeof diffLines>>();
  const [message, notify] = useState("正在比较…");
  const same = before.sha256 === after.sha256;
  const large = Math.max(before.bytes, after.bytes) > limit;
  useEffect(() => {
    if (same || large) return;
    const controller = new AbortController();
    const signal = controller.signal;
    Promise.all([
      readSource(before, before.url, signal),
      readSource(after, after.url, signal),
      import("diff"),
    ])
      .then(([a, b, { diffLines }]) => {
        if (controller.signal.aborted) return;
        if (a.includes("\0") || b.includes("\0"))
          return notify("仅支持 UTF-8 文本，请下载后比较。");
        const diff = diffLines(a, b, { maxEditLength: 1500, timeout: 120 });
        if (!diff) return notify("差异过多，请下载后比较。");
        set(diff);
      })
      .catch(() => {
        if (!controller.signal.aborted) notify("无法校验或解析为 UTF-8 文本，请重试或下载文件。");
      });
    return () => controller.abort();
  }, [before, after, same, large]);
  if (same) return <p>内容相同 · SHA-256 一致</p>;
  if (large) return <p>内容不同 · 超过 128 KiB，请下载后比较。</p>;
  if (!changes) return <small role="status">{message}</small>;
  return (
    <section className="version-diff" aria-label="逐行差异">
      {changes.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: A comparison is immutable for the selected file pair.
        <pre key={index} data-change={part.added ? "added" : part.removed ? "removed" : "same"}>
          {part.value.replace(/^(?!$)/gm, part.added ? "+ " : part.removed ? "− " : "  ")}
          {!part.value.endsWith("\n") && " 〔行末无换行〕"}
        </pre>
      ))}
    </section>
  );
}

type Attempt = TaskDetail["attempts"][number];

function verdict(attempt: Attempt, deliveryId?: string) {
  if (attempt.id === deliveryId) return "最终交付";
  if (attempt.decision === "reject") return "已退回";
  if (attempt.decision === "accept") return "阶段通过";
  return "";
}

export function TaskVersions({ item, delivery }: { item: TaskDetail; delivery?: Attempt }) {
  const [open, toggle] = useState(false);
  const [left, selectLeft] = useState("");
  const [right, selectRight] = useState("");
  const versions = useMemo(
    () =>
      item.attempts.flatMap((attempt, i) =>
        attempt.outputs.map((file) => ({
          ...file,
          label: `第 ${item.count - i} 轮 · ${file.name}`,
          verdict: verdict(attempt, delivery?.id),
          final: attempt.id === delivery?.id,
          url: `/v1/sessions/${item.sessionId}/files/${file.id}`,
        })),
      ),
    [item.attempts, item.count, item.sessionId, delivery?.id],
  );
  const sessionId = item.sessionId;
  if (!sessionId || !versions.length) return null;
  const after = versions.find((v) => v.id === right) ?? versions[0];
  const before =
    versions.find((v) => v.id === left) ??
    versions.find((v) => v.id !== after.id && v.name === after.name) ??
    versions.find((v) => v.id !== after.id);
  const options = versions.map((v) => (
    <option key={v.id} value={v.id}>
      {v.label}
      {v.verdict && ` · ${v.verdict}`}
    </option>
  ));
  return (
    <article className="task-versions">
      <strong>各轮文件 · {versions.length} 份</strong>
      {delivery && !delivery.outputs.length && <p>最终交付无附件，以下文件来自历史轮次。</p>}
      {item.attempts.map(
        (attempt, index) =>
          attempt.outputs.length > 1 && (
            <TaskArchive
              key={attempt.id}
              files={attempt.outputs}
              sessionId={sessionId}
              round={item.count - index}
              verdict={verdict(attempt, delivery?.id)}
            />
          ),
      )}
      {versions.map((v) => (
        <div className="version-file" key={v.id}>
          <span>
            {v.verdict && (
              <strong className={v.final ? "final-file" : undefined}>{v.verdict} · </strong>
            )}
            {v.label}{" "}
            <small title={v.sha256}>
              {v.bytes} 字节 · {v.sha256.slice(0, 10)}
            </small>
          </span>
          <a href={v.url} download={v.name} aria-label={`下载${v.label} ${v.verdict}`}>
            下载
          </a>
        </div>
      ))}
      {before && (
        <details onToggle={(e) => toggle(e.currentTarget.open)}>
          <summary>对比版本</summary>
          {open && (
            <>
              <div className="business-form version-select">
                <label>
                  基准文件
                  <select value={before.id} onChange={(e) => selectLeft(e.target.value)}>
                    {options}
                  </select>
                </label>
                <label>
                  对比文件
                  <select
                    value={after.id}
                    onChange={(e) => {
                      selectLeft(before.id);
                      selectRight(e.target.value);
                    }}
                  >
                    {options}
                  </select>
                </label>
              </div>
              <Comparison key={before.id + after.id} before={before} after={after} />
            </>
          )}
        </details>
      )}
    </article>
  );
}
