import { z } from "zod";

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
export function commandPreview(input: unknown) {
  const parsed = z.object({ command: z.string() }).safeParse(input);
  return parsed.success ? displayText(parsed.data.command, 2048) : undefined;
}
const output = z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number().int() });
export function bashOutput(content: unknown) {
  const parsed = z
    .union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))])
    .safeParse(content);
  if (!parsed.success) return {};
  const value = typeof parsed.data === "string" ? parsed.data : parsed.data[0]?.text;
  if (!value) return {};
  try {
    const { stdout, stderr, exitCode } = output.parse(JSON.parse(value));
    return { exitCode, stdout: displayText(stdout, 2048), stderr: displayText(stderr, 1024) };
  } catch {
    return {};
  }
}
