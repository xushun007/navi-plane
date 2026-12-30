import type { ArtifactRef, SessionInput } from "@navi/protocol/public";
import { z } from "zod";

const pending = z.object({ key: z.uuid(), digest: z.string().length(64) });
type Pending = z.infer<typeof pending>;
const memory = new Map<string, Pending>();
const slot = (id: string) => `navi.pending.${id || "new"}`;

export function unconfirmed(id: string) {
  const saved = memory.get(id);
  if (saved) return saved;
  try {
    return pending.safeParse(JSON.parse(sessionStorage.getItem(slot(id)) ?? "null")).data;
  } catch {
    return undefined;
  }
}

export async function submissionKey(
  id: string,
  ref: string | null,
  text: string,
  files: SessionInput[],
  continueFrom?: string,
  artifact?: ArtifactRef,
  projectId?: string,
) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      id,
      ref,
      text,
      files,
      ...(projectId ? [{ projectId }] : []),
      ...(continueFrom ? [continueFrom] : []),
      ...(artifact ? [artifact.fileId, artifact.baseId] : []),
      ...(artifact?.projectVersion ? [artifact.projectVersion] : []),
    ]),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
  const previous = unconfirmed(id);
  if (previous?.digest === digest) return previous.key;
  const entry = { key: crypto.randomUUID(), digest };
  memory.set(id, entry);
  try {
    sessionStorage.setItem(slot(id), JSON.stringify(entry));
  } catch {
    /* Storage can be disabled. */
  }
  return entry.key;
}

export function acknowledge(id: string, key: string) {
  if (unconfirmed(id)?.key !== key) return;
  memory.delete(id);
  try {
    sessionStorage.removeItem(slot(id));
  } catch {
    /* In-memory state was cleared. */
  }
}
