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

// Keep uploaded HTML in the literal source viewer. Only published HTML gets run controls.
export const isHtmlArtifact = (file: FileInfo) =>
  file.kind === "output" && /\.html$/i.test(file.name);
export const isSourceFile = (name: string) =>
  /\.(?:md|markdown|html?|css|scss|less|sql|[cm]?[jt]sx?|jsonl?|jsonc|ndjson|ya?ml|xml|toml|ini|py|java|go|rs|c|h|cpp|cs|sh|bash|rb|php|kt|swift|vue|diff|patch|lua|r|graphql)$/i.test(
    name,
  );
