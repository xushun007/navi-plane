import { expect, it } from "vitest";
import {
  loadRegistry,
  parseProvider,
  describe as publicTarget,
} from "../../apps/agent-server/src/bootstrap/config.ts";

const env = {
  MODEL_BASE_URL: "https://example.org/anthropic/",
  MODEL_API_KEY: "test-key",
  MODEL_NAME: "model-a",
};
it("keeps credentials server-side and allows rotation without changing the session target", () => {
  const config = parseProvider(env);
  expect(config?.baseURL).toBe("https://example.org/anthropic");
  const target = publicTarget(config);
  expect(target).toEqual({ model: "model-a", ref: expect.any(String) });
  expect(publicTarget(parseProvider({ ...env, MODEL_API_KEY: "replacement" }))).toEqual(target);
  expect(
    publicTarget(parseProvider({ ...env, MODEL_BASE_URL: "https://other.example.org" })),
  ).not.toEqual(target);
});
it("rejects incomplete configurations and plaintext remote endpoints", () => {
  expect(parseProvider({ ...env, MODEL_API_KEY: "" })).toBeNull();
  expect(parseProvider({ ...env, MODEL_BASE_URL: "http://example.org" })).toBeNull();
  expect(parseProvider({ ...env, MODEL_BASE_URL: "https://example.org?key=test" })).toBeNull();
});

const agent = {
  id: "writer",
  name: "Writer",
  description: "Polish drafts",
  model: "model-b",
  instructions: "private-role",
};
function registry(agents: unknown[], overrides: NodeJS.ProcessEnv = {}) {
  return loadRegistry({ ...env, ...overrides, NAVI_AGENTS: JSON.stringify(agents) });
}

it("versions normalized agent definitions and resolves only trusted tools", () => {
  const initial = registry([agent]);
  const [profile] = initial.capabilities.agents;
  expect(initial.capabilities.target).toEqual(publicTarget(parseProvider(env)));
  expect(profile.agent.tools).toEqual([]);
  expect(JSON.stringify(initial.capabilities)).not.toMatch(/private-role|test-key|example.org/);
  const rotated = registry([{ tools: [], ...agent }], { MODEL_API_KEY: "rotated" });
  expect(rotated.capabilities).toEqual(initial.capabilities);
  expect(rotated.resolve(profile)?.key).toBe("rotated");
  expect(
    initial.resolve({ ...profile, agent: { ...profile.agent, tools: ["save_file"] } }),
  ).toBeNull();
  for (const update of [
    { instructions: "changed" },
    { model: "different" },
    { tools: ["save_file"] },
    { id: "new" },
  ]) {
    const modified = registry([{ ...agent, ...update }]);
    expect(modified.resolve(profile)).toBeNull();
    expect(modified.capabilities.agents[0].ref).not.toBe(profile.ref);
  }
  expect(
    registry([agent], { MODEL_BASE_URL: "https://other.example.org" }).resolve(profile),
  ).toBeNull();
  expect(loadRegistry({ ...env, NAVI_AGENTS: "" }).capabilities.agents).toEqual([]);
});

it("rejects malformed or unsafe agent configuration without logging its contents", () => {
  for (const agents of [
    [agent, agent],
    [{ ...agent, tools: ["shell"] }],
    [{ ...agent, key: "secret" }],
    [{ ...agent, tools: ["save_file", "save_file"] }],
    [{ ...agent, instructions: "" }],
  ]) {
    expect(() => registry(agents)).toThrow(/^Invalid NAVI_AGENTS configuration$/);
  }
  expect(() => loadRegistry({ ...env, NAVI_AGENTS: "invalid private-role" })).toThrow(
    /^Invalid NAVI_AGENTS configuration$/,
  );
  expect(() => registry([agent], { MODEL_API_KEY: "" })).toThrow(/requires/);
});

it("only enables the general sandbox from server policy and respects restricted profiles", () => {
  const restricted = registry([{ ...agent, tools: [] }], { NAVI_DEFAULT_SANDBOX: "true" });
  const target = restricted.capabilities.target;
  if (!target) throw Error("No target");
  expect(target.sandbox).toBe(true);
  expect(restricted.resolve(target)?.sandbox).toBe(true);
  expect(restricted.resolve(restricted.capabilities.agents[0])?.sandbox).toBeUndefined();
  const plain = loadRegistry(env);
  expect(plain.resolve(target)).toBeNull();
  expect(plain.capabilities.target?.ref).not.toBe(target.ref);
  expect(restricted.resolve({ ...target, sandbox: false })).toBeNull();
  expect(restricted.resolve({ ...target, sandboxVersion: undefined })).toBeNull();
});

it("sets reasoning effort for default and named agents without changing the session target", () => {
  const settings = { ...env, NAVI_AGENTS: JSON.stringify([agent]) };
  const baseline = loadRegistry(settings);
  const low = loadRegistry({ ...settings, MODEL_REASONING_EFFORT: "low" });
  expect(low.capabilities).toEqual(baseline.capabilities);
  for (const target of [baseline.capabilities.target, ...baseline.capabilities.agents]) {
    if (!target) throw new Error("Missing target");
    expect(low.resolve(target)?.effort).toBe("low");
    expect(baseline.resolve(target)?.effort).toBeUndefined();
  }
  expect(() => loadRegistry({ ...settings, MODEL_REASONING_EFFORT: "invalid" })).toThrow(
    "MODEL_REASONING_EFFORT",
  );
});
