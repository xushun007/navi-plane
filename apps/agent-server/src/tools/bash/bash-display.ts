import { maxChangeNames, type Step, workChange } from "@navi/protocol/public";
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
export function safeName(name: string) {
  return (
    displayText(name, 160) === name &&
    !/(?:^|\/)(?:id_rsa|id_ed25519)|\.(?:pem|key|p12|pfx)$/i.test(name)
  );
}

export type ShellChanges = Required<Pick<Step, "changes" | "changesTotal">>;
export function fileChanges(before: [string, string][], after: [string, string][]): ShellChanges {
  const original = new Map(before);
  const current = new Map(after);
  const changes: ShellChanges["changes"] = [];
  let changesTotal = 0;
  for (const path of new Set([...original.keys(), ...current.keys()])) {
    if (original.get(path) === current.get(path)) continue;
    changesTotal++;
    if (!path.startsWith("/work/") || changes.length >= maxChangeNames) continue;
    const name = path.slice(6);
    if (!workChange.shape.name.safeParse(name).success || !safeName(name)) continue;
    changes.push({
      name,
      kind: !original.has(path) ? "created" : !current.has(path) ? "deleted" : "modified",
    });
  }
  return { changes, changesTotal };
}

export function commandPreview(input: unknown) {
  const parsed = z.object({ command: z.string() }).safeParse(input);
  return parsed.success ? displayText(parsed.data.command, 2048) : undefined;
}
const output = z.object({ stdout: z.string(), stderr: z.string(), exitCode: z.number().int() });
function resultText(content: unknown) {
  const parsed = z
    .union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))])
    .safeParse(content);
  if (!parsed.success) return;
  return typeof parsed.data === "string" ? parsed.data : parsed.data[0]?.text;
}

// Do not persist SDK diagnostics. They may echo source code or credentials.
const failures = new Map([
  [
    "Command failed, cancelled or exceeded sandbox limits.",
    "命令执行失败、取消或超出沙箱限制，文件变更未提交。",
  ],
  ["Invalid name.", "文件名无效，请使用不含路径和保留字符的文件名。"],
  ["Supply exactly one file source.", "需要提供且仅提供一种文件来源。"],
  [
    "Cannot read a UTF-8 file from /work.",
    "无法从 /work 读取 UTF-8 文件，请检查路径、大小和上次命令的退出码。",
  ],
  [
    "Content must be nonempty UTF-8 text",
    "文件内容需为非空 UTF-8 文本，最多 128000 字符，不含空字符。",
  ],
  ["Duplicate filename.", "同名文件已暂存，内容不同。"],
  ["File limit reached.", "本轮暂存文件数量已达上限。"],
]);
export function toolFailure(content: unknown) {
  const text = resultText(content);
  if (!text) return;
  for (const [prefix, description] of failures) {
    if (text.startsWith(prefix)) return description;
  }
}
export function bashOutput(content: unknown) {
  const value = resultText(content);
  if (!value) return {};
  try {
    const { stdout, stderr, exitCode } = output.parse(JSON.parse(value));
    return { exitCode, stdout: displayText(stdout, 2048), stderr: displayText(stderr, 1024) };
  } catch {
    return {};
  }
}
