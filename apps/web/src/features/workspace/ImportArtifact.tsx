import type { WorkList } from "@navi/protocol/public";
import { useEffect, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

type Choice = { id: string; name: string; turn: number };
type Props = { sessionId: string; list: WorkList; imported: (path: string) => Promise<void> };

export function ImportArtifact({ sessionId, list, imported }: Props) {
  const [expanded, show] = useState(false);
  const [files, setFiles] = useState<Choice[]>();
  const [selected, select] = useState("");
  const [pending, busy] = useState(false);
  const [error, fail] = useState("");
  const [result, report] = useState("");
  const file = files?.find((item) => item.id === selected);
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setFiles(undefined);
    fail("");
    api
      .history(sessionId)
      .then((runs) => {
        if (!active) return;
        setFiles(
          runs
            .flatMap((run, index) =>
              run.status === "SUCCEEDED"
                ? run.files
                    .filter((f) => f.kind === "output" && !f.name.startsWith("."))
                    .map((f) => ({ id: f.id, name: f.name, turn: index + 1 }))
                : [],
            )
            .reverse(),
        );
      })
      .catch(() => {
        if (active) fail("无法读取历史产物，请收起后重试。");
      });
    return () => {
      active = false;
    };
  }, [sessionId, expanded]);
  async function copy() {
    if (!file || pending) return;
    busy(true);
    fail("");
    report("");
    try {
      const response = await fetch(`/v1/sessions/${sessionId}/workspace/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: list.version, fileId: file.id }),
        signal: AbortSignal.timeout(list.volumeState === "live" ? 60000 : 30000),
      });
      if (!response.ok) {
        const code = (await response.json().catch(() => null))?.code;
        fail(
          code === "PATH_EXISTS"
            ? "工作区已有同名文件或目录，未覆盖。"
            : response.status === 409
              ? "工作区已更新或正在使用，请刷新后重试。"
              : response.status === 413
                ? "工作区容量不足。"
                : response.status === 404
                  ? "产物已不可用。"
                  : "导入未确认，请刷新工作区检查。",
        );
        return;
      }
      select("");
      report(`已复制到 /work/${file.name}`);
      await imported(file.name);
    } catch {
      fail("连接中断，导入结果未知。请先刷新工作区检查。");
    } finally {
      busy(false);
    }
  }
  return (
    <details className="work-import" onToggle={(event) => show(event.currentTarget.open)}>
      <summary>从本会话导入产物</summary>
      <div className="work-settings">
        <span>复制所选版本到 /work，保留原产物。不会覆盖同名文件。</span>
        {!files && !error && <span role="status">正在读取产物…</span>}
        {files?.length === 0 && <span>暂无可导入的产物。</span>}
        {!!files?.length && (
          <>
            <select
              aria-label="选择历史产物"
              value={selected}
              disabled={pending}
              onChange={(e) => {
                select(e.target.value);
                fail("");
                report("");
              }}
            >
              <option value="">选择历史产物</option>
              {files.map((item) => (
                <option key={item.id} value={item.id}>
                  第 {item.turn} 轮 · {item.name}
                </option>
              ))}
            </select>
            <Button
              disabled={!file || pending || list.running || list.workspace?.status === "archived"}
              onClick={() => void copy()}
            >
              {pending ? "正在导入…" : "导入工作区"}
            </Button>
          </>
        )}
        {result && <span role="status">{result}</span>}
        {error && <span role="alert">{error}</span>}
      </div>
    </details>
  );
}
