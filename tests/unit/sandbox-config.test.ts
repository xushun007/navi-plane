import { expect, it } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { parseSandbox, sandboxEnvironment } from "../../apps/agent-server/src/sandbox/config.ts";
import { capabilities, matchesTarget } from "../../packages/protocol/src/public.ts";

const agent = { id: "developer", name: "Developer", model: "model", instructions: "Run code." };
const local = {
  MODEL_NAME: "model",
  MODEL_API_KEY: "model-key",
  MODEL_BASE_URL: "https://model.example",
  NAVI_DEFAULT_SANDBOX: "true",
  NAVI_AGENTS: JSON.stringify([
    { ...agent, tools: ["bash"] },
    { ...agent, id: "reader", tools: ["save_file"] },
  ]),
};
const cloud = {
  SANDBOX_PROVIDER: "e2b",
  SANDBOX_API_KEY: "sandbox-secret",
  SANDBOX_API_URL: "https://api.agent.example/",
  SANDBOX_DOMAIN: "agent.example",
};

it("keeps cloud credentials and private endpoint settings out of capabilities", () => {
  const registry = loadRegistry({ ...local, ...cloud });
  const { target, agents } = capabilities.parse(registry.capabilities);
  expect(JSON.stringify(registry.capabilities)).not.toMatch(
    /model-key|sandbox-secret|agent\.example/,
  );
  if (!target) throw new Error("missing target");
  for (const option of [target, agents?.[0]]) {
    if (!option) throw new Error("missing option");
    expect(option.cloud).toEqual({ allowInternet: false });
    expect(registry.resolve(option)?.cloud).toEqual({
      apiKey: "sandbox-secret",
      apiUrl: "https://api.agent.example",
      domain: "agent.example",
      template: "code-interpreter-v1",
      idleSeconds: 1800,
      retentionSeconds: 604800,
      maxConcurrent: 3,
      allowInternet: false,
    });
    expect(registry.resolve({ ...option, cloud: undefined })).toBeNull();
    expect(registry.resolve({ ...option, cloud: { allowInternet: true } })).toBeNull();
  }
  const restricted = registry.capabilities.agents[1];
  expect(restricted).toEqual(loadRegistry(local).capabilities.agents[1]);
  expect(registry.resolve(restricted)?.cloud).toBeUndefined();
  const plain = loadRegistry({ ...local, ...cloud, NAVI_DEFAULT_SANDBOX: "false" });
  expect(plain.capabilities.target?.cloud).toBeUndefined();
  expect(plain.resolve(registry.capabilities.agents[0])?.cloud).toBeDefined();
});

it("pins cloud sessions across credentials and capacity changes but rejects runtime or network changes", () => {
  const initial = loadRegistry({ ...local, ...cloud });
  const profiles = initial.capabilities;
  const rotated = loadRegistry({
    ...local,
    ...cloud,
    SANDBOX_API_KEY: "rotated",
    SANDBOX_MAX_CONCURRENT: "7",
  });
  expect(rotated.capabilities).toEqual(profiles);
  expect(rotated.resolve(profiles.agents[0])?.cloud?.apiKey).toBe("rotated");
  for (const change of [
    { SANDBOX_PROVIDER: "just-bash" },
    { SANDBOX_ALLOW_INTERNET: "true" },
    { SANDBOX_API_URL: "https://api.another.example" },
    { SANDBOX_DOMAIN: "other.example" },
    { SANDBOX_TEMPLATE: "custom-v2" },
  ]) {
    const next = loadRegistry({ ...local, ...cloud, ...change });
    expect(matchesTarget(next.capabilities.target, profiles.target)).toBe(false);
    expect(next.resolve(profiles.agents[0])).toBeNull();
  }
  expect(loadRegistry(local).capabilities).toEqual(
    loadRegistry({ ...local, SANDBOX_PROVIDER: "just-bash" }).capabilities,
  );
});

it("selects an entire environment source to prevent credential redirection", () => {
  expect(parseSandbox(sandboxEnvironment(cloud, {}))?.apiKey).toBe(cloud.SANDBOX_API_KEY);
  const partial = sandboxEnvironment(
    { ...local, ...cloud },
    { SANDBOX_PROVIDER: "e2b", SANDBOX_API_URL: "https://untrusted.example" },
  );
  expect(partial.MODEL_NAME).toBe(local.MODEL_NAME);
  expect(partial.SANDBOX_API_KEY).toBeUndefined();
  expect(() => parseSandbox(partial)).toThrow(/E2B/);
  expect(
    parseSandbox(sandboxEnvironment(cloud, { SANDBOX_PROVIDER: "just-bash" })),
  ).toBeUndefined();
});

it("rejects incomplete or malformed cloud configuration without disclosing values", () => {
  for (const overrides of [
    { SANDBOX_API_KEY: "" },
    { SANDBOX_API_URL: "http://insecure.example" },
    { SANDBOX_API_URL: "https://user:secret@host.example" },
    { SANDBOX_API_URL: "https://host.example?token=secret" },
    { SANDBOX_API_URL: "https://host.example/not-an-origin" },
    { SANDBOX_DOMAIN: "other.example:443" },
    { SANDBOX_DOMAIN: "https://other.example" },
    { SANDBOX_DOMAIN: "other.example/path" },
    { SANDBOX_ALLOW_INTERNET: "on" },
    { SANDBOX_IDLE_TIMEOUT_SECONDS: "299" },
    { SANDBOX_RETENTION_SECONDS: "1800" },
    { SANDBOX_IDLE_TIMEOUT_SECONDS: "86401" },
    { SANDBOX_MAX_CONCURRENT: "0" },
    { SANDBOX_MAX_CONCURRENT: "1.2" },
  ])
    expect(() => loadRegistry({ ...local, ...cloud, ...overrides })).toThrow(
      /^Invalid E2B sandbox configuration \([a-zA-Z, ]+\)$/,
    );
  expect(() => parseSandbox({ SANDBOX_PROVIDER: "unknown" })).toThrow(/^Invalid SANDBOX_PROVIDER$/);
});
