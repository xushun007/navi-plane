import { maxChangeNames, type Step, workChange } from "@navi/protocol/public";
import { z } from "zod";
import { displayText } from "../display-text.ts";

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
    "Cloud sandbox failure: mount_missing.",
    "此会话未配置持久卷，命令未执行。请使用 /work，或新建启用 AgenticFS 的会话。",
  ],
  [
    "Cloud sandbox failure: mount_denied.",
    "云端拒绝挂载存储，请核对存储卷、RAM 角色和接入点权限。",
  ],
  [
    "Cloud sandbox failure: mount_isolation.",
    "无法隔离工作区存储，已停止执行。请检查沙箱模板和挂载权限。",
  ],
  ["Cloud sandbox failure: auth.", "云沙箱认证失败，请核对 API Key、有效期和地域。"],
  ["Cloud sandbox failure: provider_busy.", "云沙箱服务繁忙或触发限流，请检查配额或稍后再试。"],
  ["Cloud sandbox failure: capacity.", "当前实例的云沙箱并发已满，请稍后再试。"],
  ["Cloud sandbox failure: create.", "云沙箱创建失败，请检查配置、网络和配额。"],
  ["Cloud sandbox failure: restore.", "云沙箱无法还原工作区，请检查模板用户和文件路径。"],
  ["Cloud sandbox failure: execute.", "云沙箱执行中断或已过期，工作区未更新。请核对外部操作结果。"],
  [
    "Cloud sandbox failure: capture.",
    "无法保存云沙箱文件，请检查链接、文件数量和总大小。已保留之前的版本。",
  ],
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
