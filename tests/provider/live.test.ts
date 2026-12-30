import { it } from "vitest";
import { parseProvider } from "../../apps/agent-server/src/bootstrap/config.ts";
import { verifyProvider } from "../fixtures/provider-turns.ts";
import { gateway } from "../gateway/agentgateway.ts";

const turns = process.env.NAVI_LIVE_TURNS ?? "2";
it.skipIf(process.env.NAVI_LIVE_PROVIDER !== "1")(
  `streams, resumes and saves a synthetic file in ${turns} turns`,
  async () => {
    if (turns !== "2" && turns !== "21") throw Error("NAVI_LIVE_TURNS must be 2 or 21");
    const direct = parseProvider(process.env);
    if (!direct?.baseURL.startsWith("https://"))
      throw new Error("Set MODEL_API_KEY, MODEL_NAME and an HTTPS MODEL_BASE_URL");
    let proxy: Awaited<ReturnType<typeof gateway>> | undefined;
    try {
      const mode = process.env.NAVI_LIVE_GATEWAY;
      if (mode && !["0", "1", "detect"].includes(mode))
        throw new Error("Unknown NAVI_LIVE_GATEWAY mode");
      if (mode === "1" || mode === "detect") {
        proxy = await gateway(
          new URL(direct.baseURL),
          direct.key,
          mode === "1" ? "passthrough" : "detect",
        );
      }
      const provider = proxy ? { ...direct, baseURL: proxy.baseURL, key: proxy.key } : direct;
      await verifyProvider(provider, turns === "2" ? 2 : 21);
    } finally {
      await proxy?.close();
    }
  },
  600000,
);
