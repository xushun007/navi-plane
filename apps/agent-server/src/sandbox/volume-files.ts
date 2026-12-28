import { volumeReply } from "@navi/protocol/internal";
import { volumeReader } from "../workspace/volume-reader.ts";
import { type AgenticFS, mountCheck, type VolumePath } from "./agenticfs.ts";
import { type E2BConfig, volumePath } from "./config.ts";
import { previewGuest } from "./e2b.ts";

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
  config: E2BConfig,
  request: { sessionId: string; id: string; path?: string },
) {
  if (!config.agenticFS) return { state: "unavailable" } as const;
  const guest = await previewGuest(config, request.sessionId, request.id);
  if (!guest || typeof guest === "string") return { state: "unavailable" } as const;
  const output = await guest.run(
    volumeCommand(config.agenticFS, request.path, volumePath(config), false, request.sessionId),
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
