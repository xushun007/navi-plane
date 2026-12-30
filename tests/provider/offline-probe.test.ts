import { once } from "node:events";
import { expect, it } from "vitest";
import { messagesFixture } from "../fixtures/messages.ts";
import { verifyProvider } from "../fixtures/provider-turns.ts";

it("resumes 21 SDK turns with the original marker still present upstream", async () => {
  // Derive every response from the actual Messages payload, never the test's local state.
  const code = (raw: string) => raw.match(/Remember the exact code ([0-9a-f-]+)/)?.[1] ?? "";
  const { server, requests } = messagesFixture(
    undefined,
    undefined,
    undefined,
    (raw) => {
      const last = Array.from(raw.matchAll(/Reply only (ROUND_[0-9]+)/g)).at(-1);
      return last ? [last[1]] : ["first ", code(raw)];
    },
    (raw) =>
      raw.includes("Use save_file to save the exact code")
        ? { name: "code.txt", content: code(raw) }
        : undefined,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const endpoint = server.address();
    if (!endpoint || typeof endpoint === "string") throw Error("Expected a loopback port");
    await verifyProvider(
      { key: "test", model: "deepseek-flash", baseURL: `http://127.0.0.1:${endpoint.port}` },
      21,
    );
    expect(requests.length).toBeGreaterThanOrEqual(22);
    const marker = code(requests[0]);
    expect(marker).not.toBe("");
    expect(requests.every((request) => code(request) === marker)).toBe(true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 90000);
