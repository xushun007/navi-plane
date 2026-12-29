import { expect, it } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import {
  packageEnvironment,
  parseSandbox,
  sandboxEnvironment,
} from "../../apps/agent-server/src/sandbox/config.ts";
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
      retentionSeconds: 7200,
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

it("routes bound work and lifecycle requests exclusively to the original authority", () => {
  const owner = loadRegistry({ ...local, ...cloud });
  const other = loadRegistry({ ...local, ...cloud, SANDBOX_API_KEY: "other" });
  const target = owner.capabilities.target;
  if (!target || !owner.sandboxScope) throw Error("Missing target");
  expect(other.capabilities.target).toEqual(target);
  const request = {
    sessionId: crypto.randomUUID(),
    id: "one",
    target,
    sandboxScope: owner.sandboxScope,
  };
  expect(other.resolveBound(request)).toBeUndefined();
  expect(owner.resolveBound(request)).toBeDefined();
  for (const action of ["inspect", "pause", "resume", "destroy"] as const) {
    const route = (nodes: (typeof owner)[]) =>
      nodes.filter((node) => node.resolveSandbox({ ...request, action }));
    expect(route([other])).toHaveLength(0);
    expect(route([other, owner])).toEqual([owner]);
    expect(!!owner.resolveSandbox({ ...request, action, sandboxScope: undefined })).toBe(
      action === "inspect",
    );
  }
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

it("pins normalized exact outbound domains without changing offline sessions", () => {
  const runtime = (names: string) =>
    loadRegistry({ ...local, ...cloud, SANDBOX_ALLOWED_DOMAINS: names });
  const registry = runtime("PyPI.org, github.com,pypi.org");
  const option = registry.capabilities.target;
  if (!option) throw new Error("missing cloud target");
  expect(option.cloud).toEqual({
    allowInternet: false,
    allowedDomains: ["github.com", "pypi.org"],
  });
  expect(runtime("github.com,pypi.org").capabilities.target).toEqual(option);
  expect(runtime("github.com").resolve(option)).toBeNull();
  expect(runtime("").resolve(option)).toBeNull();
  expect(registry.resolve({ ...option, cloud: { allowInternet: false } })).toBeNull();
  for (const names of [
    "*.org",
    "http://example.com",
    "127.0.0.1",
    "localhost",
    "pypi.org,",
    "0.0.0.0/0",
    "example.com:443",
  ]) {
    expect(() => runtime(names)).toThrow();
  }
  expect(() =>
    parseSandbox({ ...cloud, SANDBOX_ALLOWED_DOMAINS: "pypi.org", SANDBOX_ALLOW_INTERNET: "true" }),
  ).toThrow();
});

const fsEnv = {
  ...cloud,
  SANDBOX_DOMAIN: "cn-hangzhou.sandbox.aliyuncs.com",
  SANDBOX_API_URL: "https://api.cn-hangzhou.sandbox.aliyuncs.com",
  SANDBOX_AGENTICFS_ACCESS_POINT: "ap-abc.fs-abc.cn-hangzhou.nas.aliyuncs.com:/",
  SANDBOX_ROLE_ARN: "acs:ram::1234567890123456:role/sandbox-role",
  SANDBOX_VPC_ID: "vpc-abc",
  SANDBOX_SECURITY_GROUP_ID: "sg-abc",
  SANDBOX_VSWITCH_ID: "vsw-abc",
};
it("binds AgenticFS to the target without exposing private infrastructure", () => {
  const registry = loadRegistry({ ...local, ...fsEnv });
  const target = registry.capabilities.target;
  if (!target) throw new Error("missing target");
  expect(target.cloud?.storage).toBe("agenticfs");
  expect(JSON.stringify(registry.capabilities)).not.toMatch(
    /aliyuncs|ap-abc|acs:ram|vpc-|sg-abc|vsw-/,
  );
  expect(
    loadRegistry({ ...local, ...fsEnv, SANDBOX_VPC_ID: "vpc-other" }).resolve(target),
  ).toBeNull();
  expect(registry.resolve({ ...target, cloud: { allowInternet: false } })).toBeNull();
  for (const value of [
    "",
    "host.example:/",
    "ap-x.fs.cn-shanghai.nas.aliyuncs.com:/",
    `${fsEnv.SANDBOX_AGENTICFS_ACCESS_POINT}../other`,
  ]) {
    expect(() => parseSandbox({ ...fsEnv, SANDBOX_AGENTICFS_ACCESS_POINT: value })).toThrow(
      /AgenticFS/,
    );
  }
  expect(() => parseSandbox({ ...fsEnv, SANDBOX_ROLE_ARN: "" })).toThrow(/AgenticFS/);
});

it("uses package indexes only when the required hosts are allowed", () => {
  const config = parseSandbox(cloud);
  if (!config) throw Error("missing config");
  expect(packageEnvironment(config)).toEqual({});
  expect(packageEnvironment({ ...config, allowedDomains: ["pypi.org"] })).toEqual({});
  expect(
    packageEnvironment({
      ...config,
      allowedDomains: ["registry.npmjs.org", "files.pythonhosted.org", "pypi.org"],
    }),
  ).toEqual({
    npm_config_registry: "https://registry.npmjs.org/",
    PIP_INDEX_URL: "https://pypi.org/simple",
  });
});

it("keeps cleanup independent of the model but fences credentials, endpoints and resume", () => {
  const original = loadRegistry({ ...local, ...cloud });
  const target = original.capabilities.target;
  const sandboxScope = original.sandboxScope;
  if (!target || !sandboxScope) throw Error("Missing cloud binding");
  expect(JSON.stringify(original.capabilities)).not.toContain(sandboxScope);
  const request = {
    sessionId: "owned",
    id: "guest",
    target,
    sandboxScope,
    action: "destroy" as const,
  };
  const replacement = loadRegistry(cloud);
  expect(replacement.resolve(target)).toBeNull();
  for (const action of ["inspect", "pause", "destroy"] as const)
    expect(replacement.resolveSandbox({ ...request, action })).toEqual(parseSandbox(cloud));
  expect(replacement.resolveSandbox({ ...request, action: "resume" })).toBeUndefined();
  expect(replacement.resolveSandbox({ ...request, sandboxScope: undefined })).toBeUndefined();
  expect(original.resolveBound(request)).toEqual(parseSandbox(cloud));
  expect(original.resolveBound({ ...request, sandboxScope: undefined })).toBeUndefined();
  expect(original.resolveSandbox({ ...request, sandboxScope: undefined })).toBeUndefined();
  expect(
    original.resolveSandbox({ ...request, action: "inspect", sandboxScope: undefined }),
  ).toEqual(parseSandbox(cloud));
  expect(original.resolveSandbox({ ...request, action: "resume" })).toEqual(parseSandbox(cloud));
  for (const change of [
    { SANDBOX_API_KEY: "other" },
    { SANDBOX_API_URL: "https://other.example" },
    { SANDBOX_DOMAIN: "other.example" },
  ]) {
    const other = loadRegistry({ ...local, ...cloud, ...change });
    expect(other.resolveSandbox(request)).toBeUndefined();
    expect(other.resolveBound(request)).toBeUndefined();
  }
});

it("pins private named volumes separately from dynamic mounts and local storage", () => {
  const env = { ...local, ...cloud, SANDBOX_AGENTICFS_VOLUME: "navi-test-fs" };
  const configured = loadRegistry(env);
  const target = configured.capabilities.target;
  expect(target?.cloud?.storage).toBe("agenticfs");
  expect(JSON.stringify(configured.capabilities)).not.toContain("navi-test-fs");
  if (!target) throw Error("missing target");
  expect(loadRegistry({ ...env, SANDBOX_AGENTICFS_VOLUME: "other" }).resolve(target)).toBeNull();
  expect(loadRegistry({ ...env, SANDBOX_AGENTICFS_VOLUME: "" }).resolve(target)).toBeNull();
  expect(() => parseSandbox({ ...fsEnv, SANDBOX_AGENTICFS_VOLUME: "both" })).toThrow(/AgenticFS/);
  expect(() => parseSandbox({ ...env, SANDBOX_AGENTICFS_VOLUME: "../unsafe" })).toThrow(
    /AgenticFS/,
  );
});

it("binds a single private endpoint to the named volume without publishing the address", () => {
  const env = {
    ...local,
    ...cloud,
    SANDBOX_AGENTICFS_VOLUME: "navi-test-fs",
    SANDBOX_AGENTICFS_ENDPOINT_IP: "10.1.2.3",
  };
  const registry = loadRegistry(env);
  const target = registry.capabilities.target;
  if (!target) throw Error("missing target");
  expect(registry.resolve(target)?.cloud?.agenticFS).toEqual({
    volume: "navi-test-fs",
    endpointIp: "10.1.2.3",
  });
  expect(JSON.stringify(registry.capabilities)).not.toContain("10.1.2.3");
  expect(
    loadRegistry({ ...env, SANDBOX_AGENTICFS_ENDPOINT_IP: "10.1.2.4" }).resolve(target),
  ).toBeNull();
  for (const ip of [
    "127.0.0.1",
    "169.254.169.254",
    "10.1.2.0/24",
    "172.32.1.1",
    "8.8.8.8",
    "10.1.2.300",
    "10.1.2.3,10.1.2.4",
  ]) {
    expect(() => parseSandbox({ ...env, SANDBOX_AGENTICFS_ENDPOINT_IP: ip })).toThrow(/AgenticFS/);
  }
  expect(() => parseSandbox({ ...env, SANDBOX_AGENTICFS_VOLUME: "" })).toThrow(/AgenticFS/);
});

it("binds new workspaces to /work and routes split layouts only as exact continuations", () => {
  const registry = loadRegistry({ ...local, ...fsEnv });
  const { target, agents, continuations } = capabilities.parse(registry.capabilities);
  if (!target || !agents?.[0] || !continuations) throw Error();
  for (const current of [target, agents[0]]) {
    expect(current.cloud?.workRoot).toBe("volume");
    const previous = continuations.find((option) => option.agent?.id === current.agent?.id);
    if (!previous) throw Error();
    expect(previous.ref).not.toBe(current.ref);
    expect(previous.cloud?.workRoot).toBeUndefined();
    expect(registry.resolve(previous)?.cloud?.legacyVolume).toBe(true);
    expect(registry.resolve(current)?.cloud?.legacyVolume).toBeUndefined();
    expect(registry.resolve({ ...previous, cloud: current.cloud })).toBeNull();
  }
});

it("pins AgenticFS separately from compute when the operator declares a stable storage ID", () => {
  const env = { ...local, ...cloud, SANDBOX_AGENTICFS_VOLUME: "navi-test-fs" };
  expect(loadRegistry(env).storageScope).toBe(loadRegistry(env).sandboxScope);
  const stable = { ...env, SANDBOX_STORAGE_ID: "team-1.volume-1" };
  const first = loadRegistry(stable);
  const rotated = loadRegistry({ ...stable, SANDBOX_API_KEY: "another-key" });
  expect(first.sandboxScope).not.toBe(rotated.sandboxScope);
  expect(first.storageScope).toBe(rotated.storageScope);
  expect(JSON.stringify(first.capabilities)).not.toContain(first.storageScope);
  expect(loadRegistry({ ...stable, SANDBOX_STORAGE_ID: "team-2.volume-1" }).storageScope).not.toBe(
    first.storageScope,
  );
  expect(loadRegistry({ ...stable, SANDBOX_AGENTICFS_VOLUME: "other" }).storageScope).not.toBe(
    first.storageScope,
  );
  expect(() => loadRegistry({ ...stable, SANDBOX_STORAGE_ID: "" })).toThrow();
});
