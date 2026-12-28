import { createHash } from "node:crypto";
import type { volumeImport } from "@navi/protocol/internal";
import type { z } from "zod";
import { mountCheck } from "./agenticfs.ts";
import { type E2BConfig, volumeBacked } from "./config.ts";
import { previewGuest } from "./e2b.ts";
import { browseVolume } from "./volume-files.ts";

// Stdin carries the validated artifact. Publish with link(2) so even a concurrent
// writer cannot be overwritten or observe a partially written destination.
export const importProgram = `
import os,sys,json,secrets,unicodedata
item=json.loads(sys.stdin.buffer.readline())
name=item["name"]
if "/" in name or name.startswith(".") or not name:
    raise ValueError()
root=os.open("/work",os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
key=lambda s:unicodedata.normalize("NFC",s).lower()
if any(key(other)==key(name) for other in os.listdir(root)):
    print("conflict")
    sys.exit(0)
stage=".navi-setup."+secrets.token_hex(16)
fd=os.open(stage,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600,dir_fd=root)
try:
    with os.fdopen(fd,"wb") as out:
        out.write(item["content"].encode())
        out.flush()
        os.fsync(out.fileno())
    try:
        os.link(stage,name,src_dir_fd=root,dst_dir_fd=root,follow_symlinks=False)
        print("imported")
    except FileExistsError:
        print("conflict")
finally:
    os.unlink(stage,dir_fd=root)
`;

export async function importVolumeFile(config: E2BConfig, input: z.infer<typeof volumeImport>) {
  if (!volumeBacked(config) || !config.agenticFS) return "unavailable";
  const { sessionId, id, version, file } = input;
  const list = await browseVolume(config, { sessionId, id });
  if (list.state !== "list") return "unavailable";
  if (createHash("sha256").update(`${id}:${list.revision}`).digest("hex") !== version)
    return "stale";
  const guest = await previewGuest(config, sessionId, id);
  if (!guest || typeof guest === "string") return "unavailable";
  let output = "";
  const stream = await guest.stream(
    `${mountCheck(config.agenticFS, "/work", sessionId)} && /usr/bin/python3 -I -S -c '${importProgram}'`,
    (chunk) => {
      output = (output + chunk).slice(0, 40);
    },
    AbortSignal.timeout(15000),
  );
  try {
    await stream.write(Buffer.from(`${JSON.stringify(file)}\n`));
    await stream.wait();
    if (output.trim() === "imported") return "imported";
    if (output.trim() === "conflict") return "conflict";
    return "unknown";
  } catch {
    await stream.stop().catch(() => {});
    return "unknown";
  }
}
