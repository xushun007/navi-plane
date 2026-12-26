import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { type SkillAssets, skillAssetPath, skillAssets } from "@navi/protocol/public";
import { fromBufferPromise } from "yauzl";
import { parseSkill } from "./skills.ts";

export const maxPackageBytes = 512 * 1024;
export function reviewPackage(raw: string, files?: SkillAssets, name?: string) {
  const skill = parseSkill(raw, name);
  const assets = files?.length
    ? skillAssets.parse(files).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    : undefined;
  let bytes = 0;
  const paths = new Set<string>();
  const checked = [{ path: "SKILL.md", content: skill.content }, ...(assets ?? [])];
  for (const { path, content } of checked) {
    const key = path.normalize("NFC").toLowerCase();
    const size = Buffer.byteLength(content);
    bytes += size;
    if (
      paths.has(key) ||
      key.split("/").some((p) => p.endsWith(".") || p.endsWith(" ")) ||
      key.endsWith("/skill.md") ||
      size > 65536 ||
      bytes > maxPackageBytes ||
      Buffer.from(content).toString("utf8") !== content ||
      content.includes("\0") ||
      /[\u202a-\u202e\u2066-\u2069]|-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(content)
    )
      throw new Error("Invalid skill package");
    paths.add(key);
  }
  for (const path of paths) {
    const segments = path.split("/");
    while (segments.length > 1) {
      segments.pop();
      if (paths.has(segments.join("/"))) throw new Error("Conflicting file paths");
    }
  }
  if (!assets) return skill;
  const version = createHash("sha256").update(JSON.stringify(checked)).digest("hex");
  return { ...skill, assets, profile: { ...skill.profile, version } };
}

export function unpackFiles(files: SkillAssets, folder?: string) {
  const manifests = files.filter((f) => f.path === "SKILL.md" || f.path.endsWith("/SKILL.md"));
  if (manifests.length !== 1) throw new Error();
  const [main] = manifests;
  const prefix = main.path.slice(0, -8);
  if (files.some((f) => !f.path.startsWith(prefix))) throw new Error();
  return reviewPackage(
    main.content,
    files.filter((f) => f !== main).map((f) => ({ ...f, path: f.path.slice(prefix.length) })),
    folder,
  );
}
export async function readArchive(base64: string) {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 1024 * 1024) throw new Error();
  const zip = await fromBufferPromise(bytes, {
    strictFileNames: true,
    validateEntrySizes: true,
    lazyEntries: true,
  });
  try {
    if (zip.entryCount > 100) throw new Error();
    let total = 0;
    const files: SkillAssets = [];
    for await (const entry of zip.eachEntry()) {
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      const directory = entry.fileName.endsWith("/");
      if (entry.isEncrypted() || (mode !== 0 && mode !== (directory ? 0x4000 : 0x8000)))
        throw new Error();
      if (directory) {
        skillAssetPath.parse(entry.fileName.slice(0, -1));
        continue;
      }
      const path = skillAssetPath.parse(entry.fileName);
      total += entry.uncompressedSize;
      if (files.length >= 33 || entry.uncompressedSize > 65536 || total > maxPackageBytes)
        throw new Error();
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > entry.uncompressedSize) throw new Error();
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (size !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw new Error();
      files.push({ path, content: new TextDecoder("utf8", { fatal: true }).decode(data) });
    }
    return unpackFiles(files);
  } finally {
    zip.close();
  }
}
