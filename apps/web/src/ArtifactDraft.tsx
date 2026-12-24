import type { ArtifactRef } from "@navi/protocol";
import { FileCode2, Plus, X } from "lucide-react";
import { useState } from "react";
import { useArtifactSelection } from "./ArtifactWorkspace";
import "./artifact-draft.css";

type Reference = { artifact: ArtifactRef; name: string; version: number };

export function useArtifactDraft() {
  const current = useArtifactSelection();
  const [reference, setReference] = useState<Reference>();
  const [stale, setStale] = useState<string>();
  const artifact = reference?.artifact;
  const same = Boolean(
    current && current.fileId === artifact?.fileId && current.baseId === artifact.baseId,
  );
  const reason = !current
    ? "请重新打开文件或移除引用"
    : current.saving
      ? "正在保存，请稍候"
      : current.dirty
        ? "草稿尚未保存，请先保存或放弃修改"
        : !current.latest
          ? "请切换到最新版本"
          : current.baseId === stale
            ? "版本已更新，请重新打开文件"
            : "";
  return {
    current,
    reference,
    same,
    reason,
    rejected: Boolean(artifact && artifact.baseId === stale),
    blocked: Boolean(reference && (!same || reason)),
    attach() {
      if (!current || reason) return;
      const { fileId, baseId, file, version } = current;
      setReference({ artifact: { fileId, baseId }, name: file.name, version });
    },
    clear: () => setReference(undefined),
    reject: () => setStale(artifact?.baseId),
  };
}
export type ArtifactDraft = ReturnType<typeof useArtifactDraft>;

export function ArtifactInput({ draft, busy }: { draft: ArtifactDraft; busy: boolean }) {
  const { current, reference, same, reason } = draft;
  if (!current && !reference) return null;
  const name = reference?.name ?? current?.file.name;
  const version = reference?.version ?? current?.version;
  return (
    <div className="artifact-input">
      <FileCode2 size={17} />
      <div>
        <span>
          {reference ? "本轮引用" : "当前文件"} · <bdi>{name}</bdi> · v{version}
        </span>
        <span role={draft.rejected && same ? "alert" : "status"}>
          {draft.rejected && same
            ? "引用的版本已过期，消息未发送。请重新打开文件并选择最新版本。"
            : reason ||
              (reference && !same
                ? `当前已切换到 ${current?.file.name} v${current?.version}，请更换或移除引用`
                : reference
                  ? "发送时会将此版本的 HTML 源码提供给模型"
                  : "仅在引用后发送已保存的源码")}
        </span>
      </div>
      {current && !same && (
        <button type="button" disabled={busy || !!reason} onClick={draft.attach}>
          <Plus size={14} />
          {reference ? "更换引用" : "引用此版本"}
        </button>
      )}
      {reference && (
        <button type="button" disabled={busy} aria-label="移除 HTML 引用" onClick={draft.clear}>
          <X size={16} />
        </button>
      )}
    </div>
  );
}
