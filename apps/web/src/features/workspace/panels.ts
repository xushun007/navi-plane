import type { WorkList } from "@navi/protocol/public";
import type { ComponentType } from "react";
import { ImportArtifact } from "./ImportArtifact";
import { UploadFile } from "./UploadFile";

export type WorkspacePanelProps = {
  sessionId: string;
  list: WorkList;
  imported: (path: string) => Promise<void>;
};

export const workspacePanels: Readonly<Record<string, ComponentType<WorkspacePanelProps>>> = {
  upload: UploadFile,
  importArtifact: ImportArtifact,
};
