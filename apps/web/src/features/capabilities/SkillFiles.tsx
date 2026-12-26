import { type SkillAssets, type SkillRecord, skillAssetPath } from "@navi/protocol/public";
import { lazy, Suspense, useMemo, useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

async function text(file: File) {
  try {
    return new TextDecoder("utf8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("无法读取文件，技能包仅支持 UTF-8 文本。");
  }
}
export async function skillFiles(files: File[], folder: boolean) {
  const source = { repo: "local", path: "SKILL.md" };
  const file = files[0];
  if (!folder && file?.name.toLowerCase().endsWith(".zip")) {
    if (file.size > 1024 * 1024 || !file.size) throw new Error("ZIP 需为非空文件，最大 1 MiB。");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { ...source, archive: btoa(binary) };
  }
  if (!folder) {
    if (file?.name !== "SKILL.md" || file.size > 65536 || !file.size)
      throw new Error("请选择不超过 64 KiB 的非空 SKILL.md 文件。");
    return { ...source, content: await text(file) };
  }
  if (
    !file ||
    files.length > 33 ||
    files.some((f) => f.size > 65536) ||
    files.reduce((n, f) => n + f.size, 0) > 512 * 1024
  )
    throw new Error("最多 33 个文件，每个不超过 64 KiB，合计不超过 512 KiB。");
  const root = file.webkitRelativePath.split("/")[0];
  let content: string | undefined;
  const assets: SkillAssets = [];
  for (const entry of files) {
    const path = entry.webkitRelativePath.slice(root.length + 1);
    if (!entry.webkitRelativePath.startsWith(`${root}/`) || !skillAssetPath.safeParse(path).success)
      throw new Error("目录包含隐藏文件或无效路径，请核对内容。");
    if (path === "SKILL.md") content = await text(entry);
    else assets.push({ path, content: await text(entry) });
  }
  if (!content) throw new Error("请选择根目录含 SKILL.md 的单个技能。");
  return { ...source, content, ...(assets.length && { assets }) };
}
export function AssetPreview({ assets }: { assets: SkillAssets }) {
  return (
    <section>
      <p>附带 {assets.length} 个文本文件，模型按需读取。请核对每个文件。</p>
      {assets.map((f) => (
        <details key={f.path}>
          <summary>
            {f.path} · {new Blob([f.content]).size.toLocaleString()} B
          </summary>
          <pre>{f.content}</pre>
        </details>
      ))}
    </section>
  );
}

const Archive = lazy(() => import("../projects/ProjectArchive"));
export function RevisionFiles({ skill }: { skill: SkillRecord }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.skillRevision>>>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    if (data) {
      setData(undefined);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const result = await api.skillRevision(skill.id);
      if (result.profile.version !== skill.profile.version) throw new Error();
      setData(result);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const files = useMemo(
    () =>
      data
        ? Object.fromEntries([
            ["SKILL.md", data.content],
            ...(data.assets ?? []).map((f) => [f.path, f.content]),
          ])
        : undefined,
    [data],
  );
  return (
    <section>
      <div className="cap-line">
        <Button disabled={busy} variant="ghost" onClick={load}>
          {busy ? "正在读取…" : data ? "收起内容" : "查看内容"}
        </Button>
        {files && (
          <Suspense fallback={null}>
            <Archive
              label="下载技能 ZIP"
              files={files}
              filename={`${skill.profile.name}-${skill.profile.version.slice(0, 10)}.zip`}
            />
          </Suspense>
        )}
      </div>
      {failed && <p role="alert">无法读取该版本，请重试。</p>}
      {data && (
        <>
          <pre>{data.content}</pre>
          {data.assets && <AssetPreview assets={data.assets} />}
        </>
      )}
    </section>
  );
}
