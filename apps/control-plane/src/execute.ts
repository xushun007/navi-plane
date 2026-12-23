import { setTimeout as wait } from "node:timers/promises";
import { result } from "@navi/protocol";
import { append, finish } from "./store.ts";
export async function execute(id: string, text: string) {
  try {
    const res = await fetch(`${process.env.AGENT_URL || "http://127.0.0.1:4312"}/execute`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`,
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error("Agent unavailable");
    const chars = Array.from(result.parse(await res.json()).answer);
    const size = Math.ceil(chars.length / 22);
    await wait(350);
    for (let i = 0; i < chars.length; i += size) {
      await wait(95);
      const rows = await append(id, chars.slice(i, i + size).join(""));
      if (!rows.length) return;
    }
    await finish(id, "SUCCEEDED");
  } catch {
    await finish(id, "FAILED");
  }
}
