import { type WorkList, workUpload, workUploadLimit } from "@navi/protocol/public";
import { useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";

type Props = { sessionId: string; list: WorkList; imported: (path: string) => Promise<void> };

export function UploadFile({ sessionId, list, imported }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const [choice, choose] = useState<{ file: File; version: string }>();
  const [pending, busy] = useState(false);
  const [error, fail] = useState("");
  const [result, report] = useState("");
  const stale = choice && choice.version !== list.version;
  async function upload() {
    if (!choice || pending || stale) return;
    busy(true);
    fail("");
    report("");
    const { file, version } = choice;
    try {
      if (!file.size || file.size > workUploadLimit)
        return fail("文件不能为空，大小不能超过 128,000 字节。");
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          await file.arrayBuffer(),
        );
      } catch {
        return fail("无法读取文件，请选择 UTF-8 文本。");
      }
      const data = workUpload.safeParse({ name: file.name, version, content });
      if (!data.success) return fail("文件名、格式或内容不受支持，请选择普通 UTF-8 文本文件。");
      const response = await fetch(`/v1/sessions/${sessionId}/workspace/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data.data),
        signal: AbortSignal.timeout(list.volumeState === "live" ? 60000 : 30000),
      });
      if (!response.ok) {
        const code = (await response.json().catch(() => null))?.code;
        if (code === "PATH_EXISTS") return fail("工作区已有同名文件或目录，未覆盖。");
        if (response.status === 409) return fail("工作区已更新或正在使用，请刷新后重新选择文件。");
        if (response.status === 413) return fail("工作区容量不足。");
        if (response.status === 400 || response.status === 404) return fail("文件或工作区不可用。");
        throw new Error();
      }
      report(`已上传到 /work/${file.name}`);
      await imported(file.name).catch(() => fail("上传已完成，请刷新工作区查看。"));
    } catch {
      fail("上传结果未知，请先刷新工作区检查，避免重复上传。");
    } finally {
      if (picker.current) picker.current.value = "";
      choose(undefined);
      busy(false);
    }
  }
  return (
    <details className="work-import">
      <summary>上传本地文件</summary>
      <div className="work-settings">
        <span>
          TXT、CSV、TSV 或 JSON（UTF-8），单个文件最多 128,000 字节。写入
          /work，不覆盖同名文件。请勿上传密钥。
        </span>
        <input
          ref={picker}
          type="file"
          aria-label="选择本地文件"
          accept=".txt,.csv,.tsv,.json"
          disabled={pending}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            choose(file && { file, version: list.version });
            fail("");
            report("");
          }}
        />
        <Button
          disabled={
            !choice || stale || pending || list.running || list.workspace?.status === "archived"
          }
          onClick={() => void upload()}
        >
          {pending ? "正在上传…" : "上传到工作区"}
        </Button>
        {stale && !pending && <span role="alert">工作区已更新，请重新选择文件。</span>}
        {result && <span role="status">{result}</span>}
        {error && <span role="alert">{error}</span>}
      </div>
    </details>
  );
}
