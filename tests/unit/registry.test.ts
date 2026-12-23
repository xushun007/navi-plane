import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("filters by model ref, rotates equal candidates, and drops failed probes", async () => {
  vi.stubEnv("AGENT_URLS", "http://one:4312,http://two:4312");
  const { agentCapabilities, candidatesFor, addresses } = await import(
    "../../apps/control-plane/src/registry.ts"
  );
  const target = { model: "fixture", ref: "a".repeat(64) };
  const first = { runtimeId: randomUUID(), active: 0, capacity: 1, target };
  const second = { ...first, runtimeId: randomUUID(), target: { ...target, ref: "b".repeat(64) } };
  let offline = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("http://one:") && offline) throw new Error("Connection refused");
      return Response.json(url.startsWith("http://one:") ? first : second);
    }),
  );
  expect((await candidatesFor(target)).map((n) => n.runtimeId)).toEqual([first.runtimeId]);
  expect((await candidatesFor(null))[0].runtimeId).not.toBe(
    (await candidatesFor(null))[0].runtimeId,
  );
  offline = true;
  expect(await candidatesFor(target)).toEqual([]);
  expect(await agentCapabilities()).toEqual({ target: second.target });
  expect(() => addresses("http://one,http://one/")).toThrow();
  expect(() => addresses("http://user@one")).toThrow();
});
