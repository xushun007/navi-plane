import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { AgentEvent } from "@navi/protocol/internal";
import type { DocumentPart } from "../../attachments/extract.ts";

// A deliberately bounded demo adapter. Never evaluate user input as code.
export function respond(text: string) {
  const math = text.match(/^(?:计算\s*)?(-?\d{1,7})\s*([+×*-])\s*(-?\d{1,7})$/);
  if (math) {
    const [, left, op, right] = math;
    const a = Number(left),
      b = Number(right);
    const value = op === "+" ? a + b : op === "-" ? a - b : a * b;
    return `${a} ${op === "*" ? "×" : op} ${b} = ${value}`;
  }
  if (text.startsWith("反转 ")) return Array.from(text.slice(3)).reverse().join("");
  if (/^(你好|hello|hi)/i.test(text))
    return "你好！我是 Navi，演示会话已连接。试试发送「计算 24 × 7」。";
  return `收到你的消息：${text}`;
}

export async function* fake(
  text: string,
  signal: AbortSignal,
  documents: DocumentPart[] = [],
): AsyncGenerator<AgentEvent> {
  if (documents.length) {
    const id = randomUUID();
    const name = "附件提取结果.txt";
    yield { type: "step", step: { id, tool: "save", status: "running", name } };
    const content = documents
      .map((d) => `${d.name}\n${d.image ? "图片已接收，离线模式不做视觉分析。" : d.text}`)
      .join("\n\n");
    await wait(150, undefined, { signal });
    yield {
      type: "step",
      step: { id, tool: "save", status: "success", name, characters: content.length },
    };
    yield {
      type: "delta",
      text: `已处理 ${documents.length} 个附件。离线模式仅提取文本，可下载下方文件查看。`,
    };
    yield { type: "done", publication: null, artifacts: [{ name, content }] };
    return;
  }
  const id = randomUUID();
  const result = respond(text);
  if (result.includes(" = ") && !result.startsWith("收到")) {
    yield { type: "step", step: { id, tool: "calculate", status: "running" } };
    yield { type: "step", step: { id, tool: "calculate", status: "success" } };
  }
  const chars = Array.from(result);
  const size = Math.ceil(chars.length / 22);
  await wait(350, undefined, { signal });
  for (let i = 0; i < chars.length; i += size) {
    await wait(95, undefined, { signal });
    yield { type: "delta", text: chars.slice(i, i + size).join("") };
  }
  yield { type: "done", publication: null };
}
