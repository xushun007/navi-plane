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
    "../../apps/control-plane/src/modules/scheduling/registry.ts"
  );
  const target = { model: "fixture", ref: "a".repeat(64) };
  const first = {
    executionProtocol: "workspace-v6-preflight",
    runtimeId: randomUUID(),
    active: 0,
    capacity: 1,
    target,
  };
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
  expect(await agentCapabilities()).toEqual({ target: second.target, agents: [] });
  second.executionProtocol = "workspace-v1-terminal";
  expect(await candidatesFor(null)).toEqual([]);
  expect(() => addresses("http://one,http://one/")).toThrow();
  expect(() => addresses("http://user@one")).toThrow();
});

it("deduplicates agent versions for selection while retaining all matching replicas", async () => {
  vi.stubEnv("AGENT_URLS", "http://one:4312,http://two:4312");
  const { agentCapabilities, candidatesFor } = await import(
    "../../apps/control-plane/src/modules/scheduling/registry.ts"
  );
  const agent = { id: "writer", name: "Writer", description: "", tools: [] };
  const version = { model: "fixture", ref: "f".repeat(64), agent };
  const nodes = ["one", "two"].map(() => ({
    executionProtocol: "workspace-v6-preflight",
    runtimeId: randomUUID(),
    active: 0,
    capacity: 1,
    target: null,
    agents: [{ ...version, agent: { ...agent, instructions: "private" }, key: "private" }],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(url.startsWith("http://one:") ? nodes[0] : nodes[1]),
    ),
  );
  expect(await agentCapabilities()).toEqual({ target: null, agents: [version] });
  expect((await agentCapabilities(version.ref))?.target).toEqual(version);
  expect(await candidatesFor(version)).toHaveLength(2);
  nodes[0].agents = [];
  expect((await candidatesFor(version)).map((n) => n.runtimeId)).toEqual([nodes[1].runtimeId]);
  nodes[1].agents = [];
  expect((await agentCapabilities(version.ref))?.target).toBeNull();
  expect(await candidatesFor(version)).toHaveLength(0);
});

it.each([false, true])(
  "keeps sandbox bindings across probe order and outages (reverse=%s)",
  async (reverse) => {
    const plain = { ref: "e".repeat(64), model: "fixture" };
    const sandbox = { ...plain, ref: "f".repeat(64), sandbox: true };
    const nodes = [plain, sandbox].map((target) => ({
      target,
      active: 0,
      capacity: 1,
      executionProtocol: "workspace-v6-preflight",
      runtimeId: randomUUID(),
    }));
    const urls = ["http://plain", "http://sandbox"];
    vi.stubEnv("AGENT_URLS", (reverse ? [...urls].reverse() : urls).join(","));
    let offline = false;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.startsWith(urls[1]) && offline) throw Error("offline");
      return Response.json(nodes[Number(url.startsWith(urls[1]))]);
    });
    const { candidatesFor, agentCapabilities } = await import(
      "../../apps/control-plane/src/modules/scheduling/registry.ts"
    );
    expect((await agentCapabilities())?.defaults).toHaveLength(2);
    expect((await candidatesFor(plain)).map((n) => n.runtimeId)).toEqual([nodes[0].runtimeId]);
    expect((await candidatesFor(sandbox)).map((n) => n.runtimeId)).toEqual([nodes[1].runtimeId]);
    expect(await candidatesFor({ ...plain, sandbox: true })).toEqual([]);
    offline = true;
    expect(await candidatesFor(sandbox)).toEqual([]);
    expect((await agentCapabilities(sandbox.ref))?.target).toBeNull();
  },
);

it("binds the read-only storage probe to this process and never sends model inputs", async () => {
  const { checkWorkspaces } = await import(
    "../../apps/control-plane/src/modules/runs/agent-client.ts"
  );
  const node = {
    runtimeId: randomUUID(),
    endpoint: "http://host",
    active: 0,
    capacity: 1,
    target: null,
  };
  const signal = new AbortController().signal;
  const input = {
    text: "sensitive",
    sessionId: randomUUID(),
    workspaceVersion: null,
    harnessState: null,
    target: null,
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ runtimeId: randomUUID(), state: "ready" }))
    .mockResolvedValueOnce(Response.json({ runtimeId: node.runtimeId, state: "ready" }))
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", request);
  await checkWorkspaces([node], input, signal).next();
  expect(request).not.toHaveBeenCalled();
  const bound = { ...input, workCheckpoint: randomUUID() };
  for (const expected of ["unknown", "ready", "unknown"]) {
    const batch = await checkWorkspaces([node], bound, signal).next();
    expect(batch.value?.nodes[0].workspaceState).toBe(expected);
  }
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    sessionId: input.sessionId,
    runtimeId: node.runtimeId,
    workCheckpoint: bound.workCheckpoint,
    workspaceVersion: null,
  });
  expect(node).not.toHaveProperty("workspaceState");
});

it.each(["reserve", "continue", "cancel"])(
  "handles a pending workspace probe on %s",
  async (mode) => {
    const { checkWorkspaces } = await import(
      "../../apps/control-plane/src/modules/runs/agent-client.ts"
    );
    const fast = {
      runtimeId: randomUUID(),
      endpoint: "http://fast",
      active: 0,
      capacity: 1,
      target: null,
    };
    const slow = { ...fast, runtimeId: randomUUID(), endpoint: "http://slow" };
    const input = {
      text: "test",
      sessionId: randomUUID(),
      workspaceVersion: randomUUID(),
      harnessState: null,
      target: null,
    };
    const controller = new AbortController();
    let complete!: () => void;
    let aborted = false;
    vi.stubGlobal("fetch", async (url: string, { signal }: { signal: AbortSignal }) => {
      if (url.startsWith(slow.endpoint)) {
        await new Promise<void>((resolve, reject) => {
          complete = resolve;
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
        return Response.json({ runtimeId: slow.runtimeId, state: "ready" });
      }
      return Response.json({ runtimeId: fast.runtimeId, state: "ready" });
    });
    const batches = checkWorkspaces([slow, fast], input, controller.signal);
    const first = await batches.next();
    expect(first.value).toMatchObject({
      partial: true,
      nodes: [{ workspaceState: "unknown" }, { workspaceState: "ready" }],
    });
    expect(aborted).toBe(false);
    if (mode === "reserve") await batches.return(undefined);
    else if (mode === "cancel") controller.abort();
    else {
      complete();
      expect((await batches.next()).value).toMatchObject({
        partial: false,
        nodes: [{ workspaceState: "ready" }, { workspaceState: "ready" }],
      });
      expect(first.value?.nodes[0].workspaceState).toBe("unknown");
    }
    await expect(batches.next()).resolves.toMatchObject({ done: true });
    expect(aborted).toBe(true);
  },
);
