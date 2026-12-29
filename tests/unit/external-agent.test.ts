import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { external } from "../../apps/agent-server/src/harness/external/http.ts";
import { targets } from "../../apps/web/src/features/chat/targets.ts";

const remote = {
  id: "review",
  name: "Review",
  description: "reviewer",
  endpoint: "https://example.org/review",
  token: String(randomUUID()),
  version: "v1",
};
function registry(value = remote) {
  return loadRegistry({ NAVI_EXTERNAL_AGENTS: JSON.stringify([value]) });
}
it("keeps external bindings private, task-only and stable across token rotation", () => {
  const server = registry();
  const declared = server.capabilities.agents[0];
  expect(targets(server.capabilities)).toEqual([]);
  expect(server.resolveExternal({ ...declared, model: "other" })).toBeUndefined();
  expect(registry({ ...remote, token: "a".repeat(16) }).resolveExternal(declared)?.token).toBe(
    "a".repeat(16),
  );
  expect(
    registry({ ...remote, endpoint: "https://example.com/other" }).resolveExternal(declared),
  ).toBeUndefined();
  for (const endpoint of [
    "http://example.com/",
    "https://test:pass@example.com/",
    "https://example.com/?token=secret",
    "invalid",
  ]) {
    expect(() => registry({ ...remote, endpoint })).toThrow(
      /^Invalid NAVI_EXTERNAL_AGENTS configuration$/,
    );
  }
});
it("fails closed on malformed, oversized and incomplete remote replies without exposing diagnostics", async () => {
  const input = {
    sessionId: randomUUID(),
    workspaceVersion: null,
    harnessState: null,
    text: "run",
    target: registry().capabilities.agents[0],
    runId: randomUUID(),
    externalTask: { taskId: randomUUID(), stage: 1, inputVersion: "a" },
  };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    for (const response of [
      new Response("private", { status: 503 }),
      new Response("a".repeat(524289)),
      new Response(""),
      new Response('{"type":"delta","text":"raw"}'),
      new Response('{"type":"result","answer":"ok","publication":null}'),
    ]) {
      fetch.mockResolvedValueOnce(response);
      const events = [];
      for await (const evt of external(input, remote, new AbortController().signal))
        events.push(evt);
      expect(events).toEqual([{ type: "error", reason: "external_agent" }]);
    }
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(fetch).toHaveBeenCalledWith(
      remote.endpoint,
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
