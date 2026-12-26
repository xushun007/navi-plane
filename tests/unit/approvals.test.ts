import { expect, it, vi } from "vitest";
import { mcpDefinitions } from "../../apps/agent-server/src/capabilities/mcp.ts";
import { decide, waitForDecision } from "../../apps/agent-server/src/execution/approvals.ts";

it("expires, cancels and consumes decisions only once for the original run", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const wait = (id: string) => waitForDecision("run", id, controller.signal);
    const first = wait("first");
    expect(decide("other", "first", true)).toBe(false);
    expect(decide("run", "first", false)).toBe(true);
    await expect(first).resolves.toBe("denied");
    expect(decide("run", "first", true)).toBe(false);
    const late = wait("late");
    vi.advanceTimersByTime(120000);
    await expect(late).resolves.toBe("expired");
    expect(decide("run", "late", true)).toBe(false);
    const cancelled = wait("cancelled");
    controller.abort();
    await expect(cancelled).resolves.toBe("denied");
    expect(decide("run", "cancelled", true)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("pins approval policy and rejects ambiguous grants", () => {
  const profile = (requireApproval?: string[]) =>
    mcpDefinitions({
      NAVI_MCP_SERVERS: JSON.stringify([
        {
          name: "sample",
          url: "https://example.org/mcp",
          tools: ["read", "write"],
          requireApproval,
        },
      ]),
    }).get("sample")?.profile;
  expect(profile(["write"])?.version).not.toEqual(profile()?.version);
  expect(profile(["write", "read"])).toEqual(profile(["read", "write"]));
  for (const invalid of [["admin"], ["write", "write"], []])
    expect(() => profile(invalid)).toThrow();
});
