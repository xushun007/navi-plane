import { useAui } from "@assistant-ui/react";
import { type WorkChange, workComparison } from "@navi/protocol/public";
import { ChevronRight, Files } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import "./changes.css";

export async function comparison(url: string, signal: AbortSignal) {
  const res = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (res.status === 410) return "missing" as const;
  if (!res.ok) throw Error();
  return workComparison.parse(await res.json());
}
export function Stats({ items }: { items: WorkChange[] }) {
  let added = 0,
    deleted = 0;
  for (const item of items) {
    if (!item.lines) continue;
    added += item.lines.added;
    deleted += item.lines.deleted;
  }
  return added || deleted ? (
    <span className="work-counts" title="已统计的文本行">
      <b>+{added}</b> <b>−{deleted}</b>
    </span>
  ) : null;
}
export function ChangeLabel({ item }: { item: WorkChange }) {
  return (
    <>
      <span data-kind={item.kind}>
        {{ added: "新增", modified: "修改", deleted: "删除" }[item.kind]}
      </span>
      <bdi title={item.path}>
        {item.path}
        {item.format === "directory" ? "/" : ""}
      </bdi>
      <Stats items={[item]} />
    </>
  );
}
export function ChangesCard({ url }: { url: string }) {
  const aui = useAui();
  const { changes } = useArtifactPanel();
  const host = useRef<HTMLDivElement>(null);
  const [items, set] = useState<WorkChange[] | null | "missing">();
  useEffect(() => {
    const abort = new AbortController();
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        comparison(url, abort.signal)
          .then((result) => set(result === "missing" ? "missing" : result.changes))
          .catch(() => {
            if (!abort.signal.aborted) set(null);
          });
      },
      { rootMargin: "180px" },
    );
    if (host.current) observer.observe(host.current);
    return () => {
      observer.disconnect();
      abort.abort();
    };
  }, [url]);
  function open(path?: string) {
    changes({
      url,
      path,
      appendDraft(feedback) {
        if (!host.current || aui.thread().getState().isDisabled)
          return "对话暂不可用，反馈已保留在面板中。";
        const composer = aui.thread.composer();
        const draft = composer.getState().text;
        const next = draft ? `${draft}\n\n${feedback}` : feedback;
        if (next.length > 1000) return "合并后超过 1000 个字符，请精简草稿或分批添加反馈。";
        composer.setText(next);
      },
    });
  }
  if (items === "missing") return <small>本轮工作区快照已不可用</small>;
  if (items?.length === 0) return null;
  return (
    <div className="work-changes" ref={host}>
      <button type="button" onClick={() => open()}>
        <Files size={16} />
        {items
          ? `${items.length} 项工作区变更`
          : items === null
            ? "变更加载失败，点击重试"
            : "查看工作区变更"}
        {items && <Stats items={items} />}
        <ChevronRight size={16} />
      </button>
      {items?.slice(0, 3).map((item) => (
        <button type="button" key={item.path} onClick={() => open(item.path)}>
          <ChangeLabel item={item} />
        </button>
      ))}
      {items && items.length > 3 && (
        <button type="button" onClick={() => open()}>
          查看全部 {items.length} 项
        </button>
      )}
    </div>
  );
}
