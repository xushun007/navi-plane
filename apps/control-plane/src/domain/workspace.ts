import { createHash } from "node:crypto";

export type WorkspaceRef = {
  sessionId: string;
  workspaceVersion: string | null;
  workCheckpoint: string | null;
};

export function workspaceVersion(ref: WorkspaceRef) {
  return createHash("sha256")
    .update(JSON.stringify([ref.sessionId, ref.workspaceVersion, ref.workCheckpoint]))
    .digest("hex");
}
