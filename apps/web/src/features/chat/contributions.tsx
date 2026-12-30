import type { Run } from "@navi/protocol/public";
import type { ComponentType } from "react";
import { FilePicker } from "../attachments/Files";
import { ChangesCard } from "../workspace/ChangesCard";

export type AttachmentSourceProps = { addFile: (file: File) => Promise<void> };

export const attachmentSources: Readonly<Record<string, ComponentType<AttachmentSourceProps>>> = {
  local: FilePicker,
};

export type TimelineProps = Pick<Run, "id" | "sessionId" | "status" | "workChanges">;

export const timelineRenderers: Readonly<Record<string, ComponentType<TimelineProps>>> = {
  changes: ({ id, sessionId, status, workChanges }) =>
    workChanges && status !== "RUNNING" ? (
      <ChangesCard url={`/v1/sessions/${sessionId}/workspace/changes/${id}`} />
    ) : null,
};
