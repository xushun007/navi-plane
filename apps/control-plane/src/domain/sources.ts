import { createHash } from "node:crypto";
import type { Artifact, FileInfo, Run, Upload } from "@navi/protocol/public";

interface SourceReader {
  download(id: string): Promise<{ name: string; data: Buffer } | null>;
  project(fileId: string, version: number): Promise<FileInfo[] | undefined>;
  htmlHead(fileId: string): Promise<FileInfo | undefined>;
}

// The reader is scoped to a single owner and session by the caller.
export async function executionSources(
  data: Pick<Run, "files" | "artifact">,
  reader: SourceReader,
) {
  async function verified(info: FileInfo, message: string) {
    const file = await reader.download(info.id);
    if (
      !file ||
      file.name !== info.name ||
      createHash("sha256").update(file.data).digest("hex") !== info.sha256
    )
      throw new Error(message);
    return file.data;
  }
  const files: Upload[] = [];
  for (const info of data.files) {
    if (info.kind !== "input") throw new Error("Invalid queued attachment");
    const contents = await verified(info, "Invalid queued attachment");
    files.push({ name: info.name, data: contents.toString("base64") });
  }
  let artifactSource: Artifact | undefined;
  let projectSource: Artifact[] | undefined;
  const ref = data.artifact;
  if (ref?.projectVersion) {
    const version = await reader.project(ref.fileId, ref.projectVersion);
    if (!version?.some((f) => f.id === ref.baseId)) throw new Error("Missing project version");
    projectSource = await Promise.all(
      version.map(async (info) => ({
        name: info.name,
        content: (await verified(info, "Invalid project source")).toString("utf8"),
      })),
    );
  } else if (ref) {
    const head = await reader.htmlHead(ref.fileId);
    if (head?.id !== ref.baseId) throw new Error("Invalid saved HTML version");
    artifactSource = {
      name: head.name,
      content: (await verified(head, "Invalid saved HTML version")).toString("utf8"),
    };
  }
  return { files, artifactSource, projectSource };
}
