// Isolated local Messages endpoint for the opt-in browser test.
import { messagesFixture } from "./messages.ts";

const { server } = messagesFixture(undefined, undefined, undefined, (raw) => {
  if (!raw.includes("advice-regression")) return ["hello", " world"];
  if (raw.includes("只规划，不执行") && raw.includes("核对数据"))
    return [JSON.stringify({ stages: ["核对数据并交付"] })];
  if (raw.includes("独立评审附件") && raw.includes("hello world"))
    return [
      JSON.stringify({
        verdict: "insufficient",
        score: 25,
        evidence: "仅有问候",
        gaps: "缺少数据",
      }),
    ];
  return ["hello", " world"];
});
server.listen(4499, "127.0.0.1");
