import { strToU8, zipSync } from "fflate";

export function archiveUrl(files: Record<string, string>) {
  const entries = Object.entries(files).map(([name, text]) => [name, strToU8(text)]);
  const zip = zipSync(Object.fromEntries(entries), { level: 1 });
  return URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: "application/zip" }));
}
