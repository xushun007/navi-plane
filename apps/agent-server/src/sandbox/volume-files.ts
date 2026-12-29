import { volumeReply } from "@navi/protocol/internal";
import { volumeReader } from "../workspace/volume-reader.ts";
import type { VolumeAccess } from "./access.ts";
import { type AgenticFS, mountCheck, type VolumePath } from "./agenticfs.ts";

// Keep the mount and every ancestor pinned. Read a requested file only from
// the traversal that computed its revision. Never pass a user path to a shell.
export function volumeCommand(
  storage: AgenticFS,
  path?: string,
  root: VolumePath = "/work",
  single = false,
  sessionId?: string,
) {
  return `${mountCheck(storage, root, sessionId)} || exit 1
/usr/bin/python3 -I -S - <<'NAVI_VOLUME'
${volumeReader(`root = os.open("${root}",flags)`, path, single)}
NAVI_VOLUME`;
}

export async function browseVolume(
  access: VolumeAccess,
  request: { sessionId: string; id: string; path?: string },
) {
  if (!access.volume) return { state: "unavailable" } as const;
  const guest = await access.lookup(request.sessionId, request.id);
  if (!guest || typeof guest === "string") return { state: "unavailable" } as const;
  const output = await guest.run(
    volumeCommand(
      access.volume.storage,
      request.path,
      access.volume.root,
      false,
      request.sessionId,
    ),
    {
      user: "user",
      cwd: "/",
      timeoutMs: 20000,
      signal: AbortSignal.timeout(22000),
      limit: 32 * 1024 * 1024,
    },
  );
  if (output.exitCode !== 0) return { state: "unavailable" } as const;
  return volumeReply.parse(JSON.parse(output.stdout));
}
