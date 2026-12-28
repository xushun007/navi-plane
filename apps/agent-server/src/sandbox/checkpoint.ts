import { randomUUID } from "node:crypto";
import { type GuestInput, legacyLimit, records } from "../workspace/work-file.ts";
import type { Guest } from "./session.ts";
import { captureCommand, decodeSnapshot, validateTree } from "./transfer.ts";

export function restoreStream(state: Parameters<typeof records>[0], attachments: GuestInput[]) {
  const chunks = records(state, attachments);
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.next();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
  });
}

// SDK command output accumulates in a single JS string. Use an unprivileged
// staging file and the streaming file API for real cloud guests.
export async function captureWork(
  guest: Guest,
  signal: AbortSignal,
  progress?: () => void,
  volume = false,
) {
  const path = guest.downloadRecords ? `/tmp/navi-${randomUUID()}.snapshot` : undefined;
  const options = { user: "user" as const, cwd: "/", signal, limit: 65536, timeoutMs: 30000 };
  try {
    const result = await guest.run(captureCommand(path, volume), {
      ...options,
      progress,
      limit: path ? 65536 : legacyLimit,
      timeoutMs: path ? 0 : 30000,
    });
    if (result.exitCode !== 0) throw Error("Capture failed");
    if (path && guest.downloadRecords)
      return validateTree(await guest.downloadRecords(path, signal, progress));
    return decodeSnapshot(result.stdout);
  } finally {
    if (path)
      await guest
        .run(`/bin/rm -f -- ${path}`, { ...options, signal: AbortSignal.timeout(5000) })
        .catch(() => {});
  }
}
