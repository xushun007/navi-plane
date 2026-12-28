import type { Run } from "@navi/protocol/public";
import { useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { Files } from "../attachments/Files";

export function PublishedFiles({ id }: { id: string }) {
  const [run, show] = useState<Run | null>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    api
      .history(id)
      .then((history) => {
        if (active)
          show(
            history.findLast(
              (r) => r.status === "SUCCEEDED" && r.files.some((file) => file.kind === "output"),
            ) ?? null,
          );
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [id]);
  if (failed) return <span role="alert">暂时无法读取历史产物</span>;
  if (!run) return <span>{run === null ? "本会话还没有已发布的文件" : "正在读取历史产物…"}</span>;
  return (
    <section className="work-published" aria-label="最近一次交付">
      <strong>最近一次交付</strong>
      <p>可直接预览或下载。交付后在 /work 中的修改不会显示在这里。</p>
      <Files run={run} kind="output" />
    </section>
  );
}
