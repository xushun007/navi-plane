import type { FileInfo } from "@navi/protocol/public";
export const network = { redirect: "error", mode: "same-origin", cache: "no-store" } as const;

export async function readSource(file: FileInfo, href: string, signal: AbortSignal) {
  const response = await fetch(href, {
    ...network,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new Error("File unavailable");
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== file.sha256) throw new Error("File integrity check failed");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

export const isMarkdown = (name: string) => /\.(md|markdown)$/i.test(name);
