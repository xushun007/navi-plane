import type { ArtifactRef, FileInfo, Run } from "@navi/protocol/public";

// Only inputs are part of a request. Newly allocated file IDs and later outputs
// must not invalidate an idempotent retry.
export function sameSubmission(
  data: Pick<Run, "text" | "files" | "artifact">,
  text: string,
  metadata: readonly FileInfo[],
  artifact?: ArtifactRef,
) {
  const prior = data.files.filter((file) => file.kind === "input");
  return (
    data.text === text &&
    data.artifact?.fileId === artifact?.fileId &&
    data.artifact?.baseId === artifact?.baseId &&
    data.artifact?.projectVersion === artifact?.projectVersion &&
    prior.length === metadata.length &&
    prior.every((file, i) => file.sha256 === metadata[i].sha256 && file.name === metadata[i].name)
  );
}
