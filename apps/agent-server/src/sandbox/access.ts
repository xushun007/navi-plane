import type { AgenticFS, VolumePath } from "./agenticfs.ts";
import type { Guest } from "./session.ts";

export type Stream = {
  write(data: Buffer): Promise<void>;
  wait(): Promise<unknown>;
  stop(): Promise<void>;
};
type ConnectedGuest = Pick<Guest, "run"> & {
  stream(command: string, output: (data: string) => void, signal: AbortSignal): Promise<Stream>;
};

// All operations must verify ownership. Lookup must never wake or renew a sandbox.
export type Lookup = (
  sessionId: string,
  id: string,
) => Promise<ConnectedGuest | "paused" | "released" | undefined>;

export interface SandboxAccess {
  lookup: Lookup;
  connectService(sessionId: string, id: string): Promise<Pick<Guest, "run">>;
  volume?: { storage: AgenticFS; root: VolumePath };
}
export type VolumeAccess = Pick<SandboxAccess, "lookup" | "volume">;
