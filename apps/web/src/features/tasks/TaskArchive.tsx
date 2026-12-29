import { artifact, type FileInfo } from "@navi/protocol/public";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { readSource } from "../artifacts/readSource";

export function TaskArchive({
  files,
  sessionId,
  round,
  verdict,
}: {
  files: FileInfo[];
  sessionId: string;
  round: number;
  verdict: string;
}) {
  const active = useRef<AbortController | null>(null);
  const [state, set] = useState<"ready" | "loading" | "error">("ready");
  useEffect(() => () => active.current?.abort(), []);
  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    set("loading");
    try {
      const names = new Set<string>();
      for (const file of files) {
        const key = file.name.normalize("NFC").toLowerCase();
        if (
          !artifact.shape.name.safeParse(file.name).success ||
          key === "__proto__" ||
          names.has(key)
        )
          throw Error();
        names.add(key);
      }
      const [{ archiveUrl }, entries] = await Promise.all([
        import("../projects/archive"),
        Promise.all(
          files.map(
            async (file) =>
              [
                file.name,
                await readSource(
                  file,
                  `/v1/sessions/${sessionId}/files/${file.id}`,
                  controller.signal,
                ),
              ] as const,
          ),
        ),
      ]);
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = archiveUrl(Object.fromEntries(entries));
      link.download = `task-round-${round}.zip`;
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      link.click();
      set("ready");
    } catch {
      if (!controller.signal.aborted) set("error");
      controller.abort();
    } finally {
      active.current = null;
    }
  }
  return (
    <>
      <Button variant="outline" disabled={state === "loading"} onClick={download}>
        {state === "loading"
          ? "正在校验文件…"
          : `下载第 ${round} 轮 ZIP${verdict ? ` · ${verdict}` : ""}`}
      </Button>
      {state === "error" && (
        <p role="alert">无法打包，请检查文件名冲突、文件完整性或网络连接后重试。</p>
      )}
    </>
  );
}
