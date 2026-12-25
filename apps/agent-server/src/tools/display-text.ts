// Only persist bounded, plain text summaries. Do not forward raw tool blocks.
export function displayText(text: string, limit: number) {
  const plain = Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return (code < 32 && c !== "\n" && c !== "\t") ||
      (code >= 127 && code <= 159) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
      ? " "
      : c;
  }).join("");
  if (
    /BEGIN .*PRIVATE KEY|\b(?:bearer|basic)\s+\S+|(?:token|secret|password|passwd|api[-_]?key|credential|authorization|cookie|access[-_]?key|private[-_]?key)|(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}|:\/\/[^\s/]+@|[A-Za-z0-9_+-]{48,}/i.test(
      plain,
    )
  )
    return "[已隐藏可能包含凭据的内容]";
  return plain.length > limit ? `${plain.slice(0, limit)}… [已截断]` : plain;
}
